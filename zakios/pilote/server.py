"""Serveur HTTP du pilote (bibliothèque standard uniquement) : accès protégé, API JSON, pages statiques.

Sécurité : jeton d'accès obligatoire (cookie de session HttpOnly/SameSite=Strict ou en-tête Bearer), limitation des
essais de connexion, en-tête `X-Zakios-Pilote` exigé sur les POST (anti-CSRF), CSP stricte sans script en ligne, corps
de requête borné, aucune clé ni variable d'environnement renvoyée au navigateur."""
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import threading
import time
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse

from . import courriel, motdepasse
from .config import Config
from .missions import Busy, Conflict, Invalid, Manager, NotFound
from .roles import verifier_version

REPO = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
STATIC = os.path.join(os.path.dirname(os.path.abspath(__file__)), "static")
TYPES = {"index.html": "text/html; charset=utf-8", "app.js": "text/javascript; charset=utf-8", "style.css": "text/css; charset=utf-8", "gsap.min.js": "text/javascript; charset=utf-8",
         "polices/familjen-grotesk.woff2": "font/woff2", "polices/atkinson-hyperlegible-next.woff2": "font/woff2"}
CSP = ("default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; font-src 'self'; "
       "base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
PERMISSIONS = "camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()"
MID = r"(p-[0-9a-f]{10})"
SOCKET_TIMEOUT = 15        # s sans donnée reçue avant de fermer la connexion
MAX_CONNECTIONS = 64       # connexions traitées en même temps (les suivantes sont fermées)


OUBLI_VALIDITE = 30 * 60           # s de validité d'un lien de réinitialisation
OUBLI_PAR_ADRESSE, OUBLI_TOTAL = 3, 6   # courriels par heure


class TropDEssais(Exception):
    pass


def _same(a, b):
    """Comparaison à temps constant ; accepte tout texte, même un caractère Unicode incomplet."""
    return isinstance(a, str) and hmac.compare_digest(a.encode("utf-8", "surrogatepass"), b.encode("utf-8", "surrogatepass"))


class Pilot:
    def __init__(self, cfg, manager=None):
        cfg.validate()
        self.cfg = cfg
        self.manager = manager or Manager(cfg)
        self.sessions = {}      # empreinte HMAC de l'id de session -> expiration (l'id lui-même n'est jamais stocké)
        self.failures = {}      # adresse -> [horodatages d'échecs de connexion]
        self.codes = {}         # sha256 d'un code de réinitialisation -> expiration (en mémoire : un redémarrage les annule)
        self.demandes = []      # (horodatage, adresse) des courriels de réinitialisation de la dernière heure
        self.lock = threading.Lock()
        self.sessions_path = os.path.join(os.path.abspath(cfg.data_dir), "sessions.json")
        self.passe = motdepasse.MotDePasse(os.path.join(os.path.abspath(cfg.data_dir), "identifiants.json"), cfg.token)
        self._load_sessions()

    # --- sessions : conservées sur disque (empreintes seulement) pour survivre à un redémarrage ---------------
    def secret(self):
        return json.dumps([self.cfg.username, self.passe.secret()]).encode()

    def _key(self, sid, secret=None):
        """Empreinte liée à l'identifiant et au mot de passe : en changer rend toutes les sessions existantes invalides."""
        return hmac.new(secret or self.secret(), sid.encode(), hashlib.sha256).hexdigest()

    def _load_sessions(self):
        try:
            with open(self.sessions_path, encoding="utf-8") as fh:
                raw = json.load(fh)
            now = time.time()
            self.sessions = {k: float(v) for k, v in raw.items() if isinstance(k, str) and len(k) == 64 and float(v) > now}
        except (OSError, ValueError, TypeError, AttributeError):
            self.sessions = {}

    def _save_sessions(self):
        """Appelé sous self.lock. Écriture atomique, fichier lisible par le seul utilisateur du service."""
        os.makedirs(os.path.dirname(self.sessions_path), exist_ok=True)
        tmp = self.sessions_path + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(self.sessions, fh)
        os.replace(tmp, self.sessions_path)

    def check_token(self, candidate):
        return self.passe.verifier(candidate)

    def check_credentials(self, username, token):
        if not self.cfg.username:
            return self.check_token(token)
        ok_user, ok_token = _same(username, self.cfg.username), self.check_token(token)
        return ok_user and ok_token

    def attempt(self, ip, check):
        """Seule voie pour essayer un secret : limite, vérification et comptage sous le même verrou, donc des essais
        simultanés ne peuvent pas dépasser la limite. TropDEssais si la limite est atteinte (même avec le bon secret)."""
        ip = self._visiteur(ip)
        with self.lock:
            now = time.time()
            self.failures = {k: r for k, v in self.failures.items() if (r := [t for t in v if now - t < 600])}
            if len(self.failures.get(ip, [])) >= self.cfg.login_failures_max:
                raise TropDEssais()
            if check():
                return True
            self.failures.setdefault(ip, []).append(now)
            return False

    def change_password(self, ip, actuel, nouveau):
        """False si le mot de passe actuel est faux (compté dans la limite d'essais). Ferme toutes les sessions."""
        def check():
            if not self.check_token(actuel):
                return False
            raison = motdepasse.refus(nouveau, actuel, self.cfg.username)
            if raison:
                raise Invalid(raison)
            self._appliquer(nouveau)
            return True
        return self.attempt(ip, check)

    def _appliquer(self, nouveau):
        """Sous self.lock : nouveau mot de passe, toutes les sessions fermées, tous les liens de réinitialisation annulés."""
        self.passe.changer(nouveau)
        self.sessions, self.codes = {}, {}
        try:
            self._save_sessions()
        except OSError:
            pass              # sans effet : les empreintes restées sur disque ne correspondent plus au mot de passe

    @staticmethod
    def _visiteur(ip):
        try:
            net = ipaddress.ip_address(ip)
            if net.version == 6:       # un visiteur IPv6 dispose en général de tout un /64
                return str(ipaddress.ip_network((net, 64), strict=False))
        except ValueError:
            pass
        return ip

    def demander_code(self, ip):
        """Envoie un lien à l'adresse de l'administrateur. La réponse ne dépend pas de l'issue de l'envoi (fil séparé)."""
        ip = self._visiteur(ip)
        with self.lock:
            now = time.time()
            self.demandes = [d for d in self.demandes if now - d[0] < 3600]
            if len(self.demandes) >= OUBLI_TOTAL or sum(d[1] == ip for d in self.demandes) >= OUBLI_PAR_ADRESSE:
                raise TropDEssais()
            self.demandes.append((now, ip))
            code = secrets.token_urlsafe(32)
            self.codes = {k: v for k, v in self.codes.items() if v > now}
            self.codes[hashlib.sha256(code.encode()).hexdigest()] = now + OUBLI_VALIDITE
        threading.Thread(target=self._envoyer_code, args=(code,), daemon=True, name="courriel").start()

    def _envoyer_code(self, code):
        try:
            courriel.envoyer(self.cfg, "ZakiOS : réinitialiser votre mot de passe", courriel.message_oubli(self.cfg, code, OUBLI_VALIDITE // 60))
        except Exception as exc:       # ni code, ni adresse dans les journaux
            print("Courriel de réinitialisation non envoyé : %s" % type(exc).__name__, flush=True)

    def reinitialiser(self, ip, code, nouveau):
        """Le code (256 bits, usage unique) suffit : pas de limite d'essais, sinon des échecs de connexion bloqueraient aussi
        la récupération. False si le code est inconnu, expiré ou déjà utilisé."""
        if not isinstance(code, str) or not re.fullmatch(r"[A-Za-z0-9_-]{43}", code):
            return False
        with self.lock:
            if self.codes.get(hashlib.sha256(code.encode()).hexdigest(), 0) <= time.time():
                return False
            raison = motdepasse.refus(nouveau, None, self.cfg.username)
            if raison:
                raise Invalid(raison)
            self._appliquer(nouveau)
            self.failures.pop(self._visiteur(ip), None)
            return True

    def new_session(self, ttl=None, secret=None):
        """`secret` : celui en vigueur AVANT la vérification ; si le mot de passe change entre-temps, la session ne vaut rien."""
        sid = secrets.token_urlsafe(32)
        with self.lock:
            now = time.time()
            self.sessions = {k: v for k, v in self.sessions.items() if v > now}
            self.sessions[self._key(sid, secret)] = now + (ttl or self.cfg.session_ttl)
            self._save_sessions()
        return sid

    def session_ok(self, sid):
        with self.lock:
            return bool(sid) and self.sessions.get(self._key(sid), 0) > time.time()

    def drop_session(self, sid):
        if not sid:
            return
        with self.lock:
            if self.sessions.pop(self._key(sid), None) is not None:
                self._save_sessions()


def bibliotheque():
    """Rôles et règles du moteur lus dans le dépôt (lecture seule) : nom, description, empreinte, texte source."""
    import hashlib
    out = []
    for rel in ["socle/REGLES.md"] + ["variantes/agents/%s" % f for f in sorted(os.listdir(os.path.join(REPO, "variantes", "agents")))]:
        with open(os.path.join(REPO, rel), "rb") as fh:
            raw = fh.read()
        text = raw.decode("utf-8")
        name, desc = os.path.basename(rel), ""
        if text.startswith("---"):
            head = text.split("---", 2)[1]
            for line in head.splitlines():
                if line.startswith("name:"):
                    name = line[5:].strip()
                if line.startswith("description:"):
                    desc = line[12:].strip().strip('"')
        out.append({"chemin": rel, "nom": name, "type": "Socle" if rel.startswith("socle") else "Agent", "description": desc,
                    "sha256": hashlib.sha256(raw).hexdigest(), "texte": text})
    return out


def make_handler(pilot):
    cfg = pilot.cfg

    class H(BaseHTTPRequestHandler):
        server_version = "ZakiOSPilote"
        sys_version = ""
        timeout = SOCKET_TIMEOUT

        def log_message(self, fmt, *args):  # pas de journalisation des URL (pas de jeton dans les journaux)
            pass

        # --- utilitaires -------------------------------------------------------------------------------------
        def _headers(self, code, ctype, length, extra=()):
            self.send_response(code)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy", CSP)
            self.send_header("X-Frame-Options", "DENY")
            self.send_header("Permissions-Policy", PERMISSIONS)
            if cfg.secure_cookie:
                self.send_header("Strict-Transport-Security", "max-age=31536000")
            for k, v in extra:
                self.send_header(k, v)
            self.end_headers()

        def _client_ip(self):
            """Adresse réelle du visiteur : X-Real-IP n'est crue que si la requête vient d'un proxy de confiance, sinon un
            attaquant pourrait la falsifier pour contourner (ou faire subir à autrui) la limite d'essais."""
            peer = self.client_address[0]
            if peer in cfg.trusted_proxies:
                try:
                    return str(ipaddress.ip_address((self.headers.get("X-Real-IP") or "").strip()))
                except ValueError:
                    pass
            return peer

        def _json(self, code, obj, extra=()):
            body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self._headers(code, "application/json; charset=utf-8", len(body), extra)
            self.wfile.write(body)

        def _err(self, code, msg, extra=()):
            self._json(code, {"erreur": msg}, extra)

        def _cookie(self):
            raw = self.headers.get("Cookie", "")
            m = re.search(r"(?:^|;\s*)zakios_pilote=([A-Za-z0-9_-]+)", raw)
            return m.group(1) if m else None

        def _authed(self):
            """Cookie de session, sinon Bearer (mode jeton seul : avec un identifiant, il le contournerait). Le Bearer passe
            par la même limite d'essais que le formulaire."""
            if pilot.session_ok(self._cookie()):
                return True
            auth = self.headers.get("Authorization", "")
            if cfg.username or not auth.startswith("Bearer "):
                return False
            return pilot.attempt(self._client_ip(), lambda: pilot.check_token(auth[7:]))

        def _body(self):
            raw = (self.headers.get("Content-Length") or "0").strip()
            if not re.fullmatch(r"[0-9]{1,12}", raw):      # « -1 » ferait lire sans limite
                raise Invalid("Content-Length invalide")
            n = int(raw)
            if n > cfg.max_body_bytes:
                raise Invalid("corps de requête trop grand")
            try:
                body = json.loads(self.rfile.read(n) or b"{}")
            except (ValueError, RecursionError):
                raise Invalid("JSON invalide")
            if not isinstance(body, dict):
                raise Invalid("objet JSON attendu")
            return body

        def _csrf_ok(self):
            if self.headers.get("X-Zakios-Pilote") != "1":
                return False
            origin = self.headers.get("Origin")
            return origin is None or urlparse(origin).netloc == self.headers.get("Host")

        # --- routes ------------------------------------------------------------------------------------------
        def do_GET(self):
            path = urlparse(self.path).path
            try:
                if path in ("/", "/index.html"):
                    return self._static("index.html")
                if path != "/index.html" and path[1:] in TYPES:      # liste fermée : aucun autre fichier du dossier n'est servi
                    return self._static(path[1:])
                if path == "/api/sante":
                    # sonde publique : le mode d'exécution n'est révélé qu'aux sessions connectées
                    connecte = self._authed()
                    out = {"ok": True, "connecte": connecte, "login_mode": "credentials" if cfg.username else "token", "oubli": cfg.oubli_actif()}
                    if connecte:
                        out["mode"] = pilot.manager.mode
                    return self._json(200, out)
                if not self._authed():
                    return self._err(401, "accès non autorisé")
                if path == "/api/etat":
                    return self._json(200, {"mode": pilot.manager.mode, "limites": pilot.manager.limites(),
                                            "exemple": {"src/pay.py": __import__("zakios.pilote.missions", fromlist=["x"]).SAMPLE_PAY}})
                if path == "/api/missions":
                    return self._json(200, {"missions": pilot.manager.lister()})
                if path == "/api/campagnes":
                    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "campagnes.json"), encoding="utf-8") as fh:
                        return self._json(200, json.load(fh))
                if path == "/api/veille":
                    with open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "veille.json"), encoding="utf-8") as fh:
                        return self._json(200, json.load(fh))
                if path == "/api/bibliotheque":
                    return self._json(200, {"composants": bibliotheque()})
                m = re.fullmatch(r"/api/missions/%s" % MID, path)
                if m:
                    return self._json(200, pilot.manager.get(m.group(1)))
                m = re.fullmatch(r"/api/missions/%s/(trace|audit|livrable)" % MID, path)
                if m:
                    mid, what = m.groups()
                    if what == "trace":
                        return self._json(200, pilot.manager.trace(mid))
                    if what == "audit":
                        return self._json(200, pilot.manager.audit(mid))
                    name, data = pilot.manager.delivered_file(mid)
                    self._headers(200, "text/markdown; charset=utf-8", len(data),
                                  [("Content-Disposition", 'attachment; filename="%s"' % name)])
                    return self.wfile.write(data)
                m = re.fullmatch(r"/api/missions/%s/(plan|revue)/([1-9])" % MID, path)
                if m:
                    mid, what, tour = m.group(1), m.group(2), int(m.group(3))
                    text = pilot.manager.plan(mid, tour) if what == "plan" else pilot.manager.review(mid, tour)
                    return self._json(200, {"tour": tour, "texte": text})
                return self._err(404, "introuvable")
            except TropDEssais:
                return self._err(429, "trop d'essais ; réessayez plus tard")
            except NotFound:
                return self._err(404, "introuvable")
            except Invalid as exc:
                return self._err(400, str(exc))

        def _static(self, name):
            with open(os.path.join(STATIC, name), "rb") as fh:
                data = fh.read()
            self._headers(200, TYPES[name], len(data))
            self.wfile.write(data)

        def do_HEAD(self):
            """Mêmes en-têtes que GET (dont Content-Length), sans corps : sondes de disponibilité."""
            class _SansCorps:
                def __init__(self, w):
                    self.w, self.n = w, 0

                def write(self, data):
                    self.n += 1
                    return self.w.write(data) if self.n == 1 else len(data)     # 1re écriture = en-têtes ; le reste = corps, ignoré

                def flush(self):
                    self.w.flush()
            vrai = self.wfile
            self.wfile = _SansCorps(vrai)
            try:
                self.do_GET()
            finally:
                self.wfile = vrai

        def do_POST(self):
            path = urlparse(self.path).path
            ip = self._client_ip()
            try:
                if not self._csrf_ok():
                    return self._err(403, "requête refusée (en-tête de protection absent)")
                if path == "/api/connexion":
                    body = self._body()
                    secret = pilot.secret()
                    if not pilot.attempt(ip, lambda: pilot.check_credentials(body.get("identifiant"), body.get("jeton"))):
                        return self._err(401, "identifiants invalides")
                    # « Se souvenir » : session longue côté serveur ; aucun mot de passe n'est conservé dans le navigateur
                    ttl = cfg.remember_ttl if body.get("souvenir") is True else cfg.session_ttl
                    sid = pilot.new_session(ttl, secret)
                    flags = "HttpOnly; SameSite=Strict; Path=/; Max-Age=%d%s" % (ttl, "; Secure" if cfg.secure_cookie else "")
                    return self._json(200, {"ok": True}, [("Set-Cookie", "zakios_pilote=%s; %s" % (sid, flags))])
                if path == "/api/deconnexion":
                    pilot.drop_session(self._cookie())
                    return self._json(200, {"ok": True}, [("Set-Cookie", "zakios_pilote=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0%s" % ("; Secure" if cfg.secure_cookie else ""))])
                if path in ("/api/mot-de-passe-oublie", "/api/reinitialiser") and not cfg.oubli_actif():
                    return self._err(404, "introuvable")
                if path == "/api/mot-de-passe-oublie":
                    pilot.demander_code(ip)
                    return self._json(202, {"ok": True})
                if path == "/api/reinitialiser":
                    body = self._body()
                    try:
                        ok = pilot.reinitialiser(ip, body.get("code"), body.get("nouveau"))
                    except OSError:
                        return self._err(500, "enregistrement impossible : le mot de passe n'a pas été changé")
                    return self._json(200, {"ok": True}) if ok else self._err(403, "lien invalide, expiré ou déjà utilisé : demandez-en un nouveau")
                if not self._authed():
                    return self._err(401, "accès non autorisé")
                if path == "/api/mot-de-passe":
                    if not cfg.username:       # jeton seul : il sert aussi aux scripts et se change sur le serveur
                        return self._err(409, "en mode jeton, l'accès se change sur le serveur")
                    body = self._body()
                    try:
                        ok = pilot.change_password(ip, body.get("actuel"), body.get("nouveau"))
                    except OSError:
                        return self._err(500, "enregistrement impossible : le mot de passe n'a pas été changé")
                    if not ok:
                        return self._err(403, "mot de passe actuel incorrect")
                    return self._json(200, {"ok": True}, [("Set-Cookie", "zakios_pilote=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0%s" % ("; Secure" if cfg.secure_cookie else ""))])
                if path == "/api/missions":
                    body = self._body()
                    mid = pilot.manager.create(body.get("demande"), body.get("criteres"), body.get("suite_de"))
                    return self._json(202, {"id": mid})
                m = re.fullmatch(r"/api/missions/%s/confirmer" % MID, path)
                if m:
                    body = self._body()
                    if not isinstance(body.get("delivery_sha256"), str):
                        raise Invalid("empreinte de livraison manquante")
                    return self._json(200, pilot.manager.confirm(m.group(1), body["delivery_sha256"]))
                return self._err(404, "introuvable")
            except TropDEssais:
                return self._err(429, "trop d'essais ; réessayez plus tard")
            except Invalid as exc:
                return self._err(400, str(exc))
            except Busy as exc:
                return self._err(429, str(exc))
            except Conflict as exc:
                return self._err(409, str(exc))
            except NotFound:
                return self._err(404, "introuvable")

    return H


class Serveur(ThreadingHTTPServer):
    """Nombre de connexions simultanées borné : au-delà, la connexion est fermée au lieu de créer un fil de plus."""
    daemon_threads = True

    def __init__(self, *args):
        self.places = threading.BoundedSemaphore(MAX_CONNECTIONS)
        super().__init__(*args)

    def process_request(self, request, client_address):
        if not self.places.acquire(blocking=False):
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.places.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.places.release()


def serve(cfg, manager=None):
    pilot = Pilot(cfg, manager)
    httpd = Serveur((cfg.host, cfg.port), make_handler(pilot))
    return httpd, pilot


def main(argv=None):
    import argparse
    ap = argparse.ArgumentParser(description="Pilote supervisé ZakiOS (jeton d'accès dans ZAKIOS_PILOT_TOKEN)")
    ap.add_argument("--data", default=None)
    ap.add_argument("--sources-root", default=None)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--port", type=int, default=8787)
    ap.add_argument("--simulation", action="store_true", help="rôles simulés : aucun appel à un modèle")
    a = ap.parse_args(argv)
    over = {"host": a.host, "port": a.port}
    if a.data:
        over["data_dir"] = a.data
    if a.sources_root:
        over["sources_root"] = a.sources_root
    cfg = Config.from_env(**over)
    if a.simulation:
        cfg.simulation = True
    if not cfg.simulation:
        verifier_version(cfg.claude_bin)
    httpd, pilot = serve(cfg)
    print("Pilote ZakiOS (%s) sur http://%s:%d — accès par jeton" % (pilot.manager.mode, cfg.host, cfg.port), flush=True)
    httpd.serve_forever()
