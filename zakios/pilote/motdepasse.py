"""Mot de passe choisi dans l'interface : conservé dans `identifiants.json` sous forme d'empreinte scrypt salée, jamais en clair.

Il remplace celui de l'environnement (ZAKIOS_PILOT_TOKEN) tant que ce dernier ne change pas. Mot de passe oublié : modifier
ZAKIOS_PILOT_TOKEN sur le serveur et redémarrer ; la valeur de l'environnement redevient alors la seule valable."""
import hashlib
import hmac
import json
import os
import secrets

MIN, MAX = 12, 200
_N, _R, _P = 2 ** 15, 8, 1


def _empreinte(texte, sel):
    return hashlib.scrypt(texte.encode("utf-8", "surrogatepass"), salt=bytes.fromhex(sel), n=_N, r=_R, p=_P, maxmem=64 * 1024 * 1024).hex()


def _creer(texte):
    sel = secrets.token_hex(16)
    return {"sel": sel, "scrypt": _empreinte(texte, sel)}


def _verifier(texte, e):
    return hmac.compare_digest(_empreinte(texte, e["sel"]), e["scrypt"])


def refus(nouveau, actuel, identifiant):
    """Raison de refuser le nouveau mot de passe, ou None."""
    if not isinstance(nouveau, str) or not MIN <= len(nouveau) <= MAX:
        return "le nouveau mot de passe doit compter entre %d et %d caractères" % (MIN, MAX)
    try:
        nouveau.encode("utf-8")
    except UnicodeEncodeError:
        return "le nouveau mot de passe contient un caractère invalide"
    if nouveau == actuel:
        return "le nouveau mot de passe doit être différent de l'actuel"
    if nouveau.strip().lower() == identifiant.lower():
        return "le mot de passe ne peut pas être l'identifiant"
    return None


class MotDePasse:
    def __init__(self, chemin, env):
        self.chemin, self.env, self.stocke = chemin, env, None
        try:
            with open(chemin, encoding="utf-8") as fh:
                d = json.load(fh)
            if _verifier(env, d["environnement"]):
                _verifier("", d["mot_de_passe"])       # contrôle de forme
                self.stocke = d["mot_de_passe"]
        except FileNotFoundError:
            pass
        except (OSError, ValueError, KeyError, TypeError, AttributeError) as exc:
            # Jamais de retour silencieux à l'ancien mot de passe.
            raise SystemExit("%s illisible (%s) : supprimez ce fichier pour revenir à ZAKIOS_PILOT_TOKEN" % (chemin, type(exc).__name__))

    def verifier(self, candidat):
        if not isinstance(candidat, str) or len(candidat) > 4096:
            return False
        if self.stocke:
            return _verifier(candidat, self.stocke)
        return hmac.compare_digest(candidat.encode("utf-8", "surrogatepass"), self.env.encode("utf-8", "surrogatepass"))

    def secret(self):
        """Valeur liée au mot de passe en vigueur : les sessions en dépendent."""
        return self.stocke["scrypt"] if self.stocke else self.env

    def changer(self, nouveau):
        """Écriture atomique, fichier lisible par le seul utilisateur du service ; en cas d'échec, rien ne change."""
        d = {"mot_de_passe": _creer(nouveau), "environnement": _creer(self.env)}
        os.makedirs(os.path.dirname(self.chemin), exist_ok=True)
        tmp = self.chemin + ".tmp"
        fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            json.dump(d, fh)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, self.chemin)
        self.stocke = d["mot_de_passe"]
