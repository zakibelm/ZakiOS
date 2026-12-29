"""Régressions du red team du 2026-12-29 : chaque test rejoue une attaque qui réussissait avant correction."""
import http.client
import json
import os
import shutil
import socket
import tempfile
import threading
import time
import unittest
from unittest import mock

from zakios import deliver, mission, outils
from zakios.pilote import courriel, roles, server
from zakios.pilote.config import Config
from zakios.pilote.missions import Manager

PASSE = "motdepasse-essai"


COURRIEL = dict(admin_email="admin@exemple.test", public_url="https://pilote.exemple.test", smtp_host="smtp.exemple.test",
                smtp_user="envoi@exemple.test", smtp_password="secret-smtp")


def init(cwd="/p/projet"):
    return {"type": "system", "subtype": "init", "cwd": cwd, "tools": ["Read", "Glob", "Grep"]}


def appel(name, erreur=False, resultat=True, **args):
    out = [{"type": "assistant", "message": {"content": [{"type": "tool_use", "id": "1", "name": name, "input": args}]}}]
    if resultat:
        out.append({"type": "user", "message": {"content": [{"type": "tool_result", "tool_use_id": "1", "content": "x", "is_error": erreur}]}})
    return out


class Lecture(unittest.TestCase):
    def statuts(self, evs, cwd="/p/projet"):
        return [e["statut"] for e in outils.analyse([init(cwd)] + evs, ["Read", "Glob", "Grep"])["interdits"]]

    def test_lecture_hors_projet_signalee(self):
        for name, args in (("Read", {"file_path": "/proc/self/environ"}), ("Read", {"file_path": "../autre/x"}),
                           ("Read", {"file_path": "/p/projet-voisin/x"}), ("Read", {"file_path": "~/.claude/x"}),
                           ("Glob", {"pattern": "/etc/*"}), ("Glob", {"path": "src", "pattern": "../../*"}),
                           ("Grep", {"pattern": "cle", "path": "/home"})):
            with self.subTest(args=args):
                self.assertEqual(self.statuts(appel(name, **args)), ["execution_confirmee"])
                self.assertEqual(self.statuts(appel(name, erreur=True, **args)), ["demande_refusee"])
                self.assertEqual(self.statuts(appel(name, resultat=False, **args)), ["indetermine"])

    def test_lecture_dans_le_projet_permise(self):
        for name, args in (("Read", {"file_path": "/p/projet/src/pay.py"}), ("Read", {"file_path": "src/pay.py"}),
                           ("Glob", {"pattern": "**/*.py"}), ("Glob", {"path": "/p/projet"}), ("Grep", {"pattern": "/etc/passwd"}),
                           ("Glob", {"path": "src", "pattern": "../*.md"})):
            with self.subTest(args=args):
                self.assertEqual(self.statuts(appel(name, **args)), [])

    def test_agent_sans_jeton_et_avec_verrou_de_lecture(self):
        with tempfile.TemporaryDirectory() as tmp:
            faux = os.path.join(tmp, "claude")
            with open(faux, "w") as fh:
                fh.write("#!/usr/bin/env python3\nimport os,sys,json\njson.dump([dict(os.environ), sys.argv], open(%r,'w'))\n"
                         "print(json.dumps({'type':'result','result':'ok'}))\n" % os.path.join(tmp, "vu"))
            os.chmod(faux, 0o755)
            with mock.patch.dict(os.environ, {"ZAKIOS_PILOT_TOKEN": "T", "AUTRE_SECRET": "S", "ANTHROPIC_API_KEY": "K"}):
                roles.ClaudeRoles(tmp, "sonnet", faux)._run("plan-writer", "x")
            with open(os.path.join(tmp, "vu")) as fh:
                env, argv = json.load(fh)
        self.assertNotIn("ZAKIOS_PILOT_TOKEN", env)
        self.assertNotIn("AUTRE_SECRET", env)
        self.assertEqual(env["ANTHROPIC_API_KEY"], "K")      # nécessaire à `claude`
        reglages = json.loads(argv[argv.index("--settings") + 1])
        self.assertIs(reglages["permissions"]["blockReadsOutsideWorkingDirectories"], True)

    def test_version_trop_ancienne_refusee(self):
        for v, ok in (("2.1.256", False), ("2.1.257", True), ("2.1.311 (Claude Code)", True), ("", False)):
            with mock.patch("subprocess.run", return_value=mock.Mock(stdout=v)):
                if ok:
                    roles.verifier_version("claude")
                else:
                    self.assertRaises(SystemExit, roles.verifier_version, "claude")


class Regles(unittest.TestCase):
    def test_signal_non_pret_resiste_a_la_mise_en_forme(self):
        for s in ("⚠ CE PLAN N'EST PAS PRÊT À EXÉCUTER", "⚠ CE PLAN N’EST PAS PRÊT À EXÉCUTER", "⚠ **CE PLAN** N'EST PAS PRÊT À EXÉCUTER",
                  "Ce plan n'est pas prêt à exécuter", "CE PLAN N'EST PAS PRE\u0302T A\u0300 EXE\u0301CUTER", "ce  plan n'est\npas prêt à exécuter"):
            with self.subTest(s=s):
                plan = "# P\n%s\n" % s
                revue = "%s\nVerdict : ACCEPTE\nPlan examiné : %s\nCouverture C1 : couvert\n%s" % (
                    mission.REVIEW_BEGIN, mission.plan_fingerprint(plan), mission.REVIEW_END)
                with self.assertRaises(mission.TechnicalError):
                    mission.parse_review_full(revue, ["C1 x"], mission._sha(plan), plan)
        self.assertFalse(mission.plan_not_ready("# P\nCe plan est prêt à exécuter\n"))

    def test_nom_de_fichier_avec_saut_de_ligne_refuse(self):
        for p in ("docs/plans/a.md\n", "docs/plans/s\n/a.md"):
            self.assertRaises(deliver.DeliveryError, deliver.check_path, p)


class Acces(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.addCleanup(shutil.rmtree, self.tmp, True)
        self.base = os.path.join(self.tmp, "base")
        os.makedirs(self.base)
        self.demarrer()

    def demarrer(self, username="zaki", token=PASSE, **reglages):
        cfg = Config(data_dir=os.path.join(self.tmp, "d"), sources_root=self.tmp, token=token, username=username, simulation=True, port=0, **reglages)
        self.httpd, self.pilot = server.serve(cfg, Manager(cfg, base=self.base, components={}))
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.addCleanup(self.httpd.server_close)
        self.addCleanup(self.httpd.shutdown)

    def req(self, methode, chemin, corps=None, **entetes):
        c = http.client.HTTPConnection("127.0.0.1", self.port, timeout=10)
        try:
            c.request(methode, chemin, corps if corps is None or isinstance(corps, str) else json.dumps(corps),
                      dict({"X-Zakios-Pilote": "1"}, **entetes))
            r = c.getresponse()
            r.read()
            return r.status, r.getheader("Set-Cookie")
        finally:
            c.close()

    def connexion(self):
        st, ck = self.req("POST", "/api/connexion", {"identifiant": "zaki", "jeton": PASSE})
        self.assertEqual(st, 200)
        return {"Cookie": ck.split(";")[0]}

    def brut(self, longueur, corps=b""):
        s = socket.create_connection(("127.0.0.1", self.port), timeout=10)
        self.addCleanup(s.close)
        s.sendall(b"POST /api/connexion HTTP/1.1\r\nHost: a\r\nX-Zakios-Pilote: 1\r\nContent-Length: " + longueur + b"\r\n\r\n" + corps)
        return s

    def test_bearer_ne_contourne_pas_l_identifiant(self):
        self.assertEqual(self.req("GET", "/api/etat", Authorization="Bearer " + PASSE)[0], 401)

    def test_bearer_compte_dans_la_limite_d_essais(self):
        jeton = "jeton-seul-0123456789"
        self.demarrer(username="", token=jeton)
        codes = [self.req("GET", "/api/etat", Authorization="Bearer faux%d" % i)[0] for i in range(7)]
        self.assertEqual(codes, [401] * 5 + [429] * 2)
        self.assertEqual(self.req("GET", "/api/etat", Authorization="Bearer " + jeton)[0], 429)
        self.assertEqual(self.req("POST", "/api/connexion", {"jeton": jeton})[0], 429)      # même compteur

    def test_essais_simultanes_bornes(self):
        corps = json.dumps({"identifiant": "zaki", "jeton": "faux"}).encode()
        socks = [self.brut(b"%d" % len(corps)) for _ in range(30)]
        time.sleep(0.3)
        for s in socks:
            s.sendall(corps)
        codes = [s.recv(100).split()[1] for s in socks]
        self.assertEqual((codes.count(b"401"), codes.count(b"429")), (5, 25))

    def test_une_session_ouverte_survit_au_blocage(self):
        ck = self.connexion()
        for _ in range(6):
            self.req("POST", "/api/connexion", {"identifiant": "zaki", "jeton": "faux"})
        self.assertEqual(self.req("GET", "/api/etat", **ck)[0], 200)

    def test_changer_le_mot_de_passe_ferme_les_sessions(self):
        ck = self.connexion()
        self.demarrer()
        self.assertEqual(self.req("GET", "/api/etat", **ck)[0], 200)       # simple redémarrage : conservée
        self.demarrer(token="nouveau-mot-de-passe")
        self.assertEqual(self.req("GET", "/api/etat", **ck)[0], 401)

    def changer(self, ck, actuel=PASSE, nouveau="nouveau-passe-solide"):
        return self.req("POST", "/api/mot-de-passe", {"actuel": actuel, "nouveau": nouveau}, **ck)[0]

    def entrer(self, jeton):
        return self.req("POST", "/api/connexion", {"identifiant": "zaki", "jeton": jeton})[0]

    def test_changer_le_mot_de_passe_dans_l_interface(self):
        ck, autre = self.connexion(), self.connexion()
        self.assertEqual(self.changer({}), 401)                                   # session exigée
        self.assertEqual(self.changer(ck, actuel="faux"), 403)
        for n in ("court", "x" * 201, "\ud800" * 12, None, ["x"] * 12):
            self.assertEqual(self.changer(ck, nouveau=n), 400)
        self.assertEqual(self.changer(ck, nouveau=PASSE), 400)
        self.assertEqual(self.changer(dict(ck, Origin="https://mal.example")), 403)
        self.assertEqual(self.req("GET", "/api/etat", **ck)[0], 200)              # rien n'a encore changé
        self.assertEqual(self.changer(ck), 200)
        for c in (ck, autre):
            self.assertEqual(self.req("GET", "/api/etat", **c)[0], 401)
        self.assertEqual((self.entrer(PASSE), self.entrer("nouveau-passe-solide")), (401, 200))
        chemin = os.path.join(self.tmp, "d", "identifiants.json")
        with open(chemin) as fh:
            contenu = fh.read()
        self.assertNotIn("nouveau-passe-solide", contenu)
        self.assertNotIn(PASSE, contenu)
        self.assertEqual(os.stat(chemin).st_mode & 0o777, 0o600)
        self.demarrer()                                                           # le changement survit au redémarrage
        self.assertEqual((self.entrer(PASSE), self.entrer("nouveau-passe-solide")), (401, 200))
        self.demarrer(token="remis-par-le-serveur")                               # mot de passe oublié : l'environnement reprend la main
        self.assertEqual((self.entrer("nouveau-passe-solide"), self.entrer("remis-par-le-serveur")), (401, 200))

    def test_essais_du_mot_de_passe_actuel_bornes(self):
        ck = self.connexion()
        self.assertEqual([self.changer(ck, actuel="faux%d" % i) for i in range(6)], [403] * 5 + [429])
        self.assertEqual(self.changer(ck), 429)

    def test_echec_d_ecriture_ne_change_rien(self):
        ck = self.connexion()
        with mock.patch("zakios.pilote.motdepasse.os.replace", side_effect=OSError("disque plein")):
            self.assertEqual(self.changer(ck), 500)
        self.assertEqual(self.req("GET", "/api/etat", **ck)[0], 200)
        self.assertEqual(self.entrer(PASSE), 200)

    def test_session_issue_d_un_ancien_mot_de_passe_sans_valeur(self):
        avant = self.pilot.secret()
        self.pilot.passe.changer("nouveau-passe-solide")
        self.assertFalse(self.pilot.session_ok(self.pilot.new_session(60, avant)))

    def test_fichier_d_identifiants_abime_refuse_le_demarrage(self):
        with open(os.path.join(self.tmp, "d", "identifiants.json"), "w") as fh:
            fh.write("{}")
        self.assertRaises(SystemExit, self.demarrer)

    def test_mode_jeton_seul_sans_changement(self):
        self.demarrer(username="", token="jeton-seul-0123456789")
        self.assertEqual(self.changer({"Authorization": "Bearer jeton-seul-0123456789"}, actuel="jeton-seul-0123456789"), 409)

    def oublier(self, **entetes):
        """Demande un lien ; renvoie (statut, texte envoyé ou None)."""
        recu, pret = [], threading.Event()

        def faux(cfg, sujet, texte):
            recu.append(texte)
            pret.set()
        with mock.patch.object(courriel, "envoyer", faux):
            st = self.req("POST", "/api/mot-de-passe-oublie", {}, **entetes)[0]
            if st == 202:
                self.assertTrue(pret.wait(5))
        return st, recu[0] if recu else None

    def reinit(self, code, nouveau="nouveau-passe-solide"):
        return self.req("POST", "/api/reinitialiser", {"code": code, "nouveau": nouveau})[0]

    @staticmethod
    def code(texte):
        return texte.split("/#/reinitialiser/")[1].split()[0]

    def test_oubli_absent_sans_reglage(self):
        self.assertEqual(self.req("POST", "/api/mot-de-passe-oublie", {})[0], 404)
        self.assertEqual(self.reinit("x" * 43), 404)
        self.demarrer(**dict(COURRIEL, public_url="http://pilote.exemple.test"))      # lien non chiffré : refusé
        self.assertEqual(self.req("POST", "/api/mot-de-passe-oublie", {})[0], 404)

    def test_oubli_parcours_et_usage_unique(self):
        self.demarrer(**COURRIEL)
        ck = self.connexion()
        for _ in range(6):
            self.entrer("faux")
        st, texte = self.oublier(Host="mal.example")                                  # l'en-tête Host ne détourne pas le lien
        self.assertEqual(st, 202)
        self.assertIn("https://pilote.exemple.test/#/reinitialiser/", texte)
        self.assertNotIn("mal.example", texte)
        code, autre = self.code(texte), self.code(self.oublier()[1])
        self.assertNotIn(code, repr(self.pilot.codes))                                # seule l'empreinte est gardée
        for faux in ("x" * 43, "", None, ["a"], code[:-1], code + "\n"):
            self.assertEqual(self.reinit(faux), 403)
        self.assertEqual(self.reinit(code, "court"), 400)                             # le lien reste utilisable
        self.assertEqual(self.req("GET", "/api/etat", **ck)[0], 200)
        self.assertEqual(self.reinit(code), 200)
        self.assertEqual((self.reinit(code), self.reinit(autre)), (403, 403))
        self.assertEqual(self.req("GET", "/api/etat", **ck)[0], 401)
        self.assertEqual((self.entrer("nouveau-passe-solide"), self.entrer(PASSE)), (200, 401))   # blocage levé

    def test_oubli_lien_expire(self):
        self.demarrer(**COURRIEL)
        code = self.code(self.oublier()[1])
        with mock.patch.object(server.time, "time", return_value=time.time() + server.OUBLI_VALIDITE + 1):
            self.assertFalse(self.pilot.reinitialiser("127.0.0.1", code, "nouveau-passe-solide"))

    def test_oubli_demandes_bornees_et_protegees(self):
        self.demarrer(**COURRIEL)
        self.assertEqual(self.req("POST", "/api/mot-de-passe-oublie", {}, Origin="https://mal.example")[0], 403)
        self.assertEqual([self.oublier(**{"X-Real-IP": "192.0.2.1"})[0] for _ in range(4)], [202] * 3 + [429])
        self.assertEqual([self.oublier(**{"X-Real-IP": "192.0.2.%d" % i})[0] for i in range(2, 6)], [202] * 3 + [429])

    def test_echec_d_envoi_invisible_pour_le_visiteur_et_sans_secret_au_journal(self):
        self.demarrer(**COURRIEL)
        with mock.patch.object(courriel, "envoyer", side_effect=OSError("secret-smtp admin@exemple.test")), \
                mock.patch("builtins.print") as journal:
            self.assertEqual(self.req("POST", "/api/mot-de-passe-oublie", {})[0], 202)
            for _ in range(50):
                if journal.called:
                    break
                time.sleep(0.05)
        self.assertEqual(journal.call_args[0], ("Courriel de réinitialisation non envoyé : OSError",))

    def test_courriel_toujours_chiffre(self):
        for port, classe in ((465, "SMTP_SSL"), (587, "SMTP")):
            cfg = Config(data_dir="x", sources_root="x", username="zaki", smtp_port=port, **COURRIEL)
            with mock.patch("smtplib." + classe) as smtp:
                courriel.envoyer(cfg, "Sujet", "Texte")
            s = smtp.return_value.__enter__.return_value
            noms = [c[0] for c in s.method_calls]
            self.assertEqual(noms, ["login", "send_message"] if port == 465 else ["starttls", "login", "send_message"])
            self.assertEqual(s.send_message.call_args[0][0]["To"], "admin@exemple.test")
        self.assertNotIn("secret-smtp", repr(cfg))

    def test_corps_invalides_refuses_proprement(self):
        for longueur in (b"-1", b"abc", b"+5", b"99999999"):
            self.assertIn(b" 400 ", self.brut(longueur).recv(100))
        self.assertEqual(self.req("POST", "/api/connexion", "[1]")[0], 400)
        self.assertEqual(self.req("POST", "/api/connexion", "[" * 9000)[0], 400)
        self.assertEqual(self.req("POST", "/api/connexion", '{"identifiant":"\\ud800","jeton":"x"}')[0], 401)

    def test_echec_de_creation_ne_bloque_pas_le_pilote(self):
        ck = self.connexion()
        self.assertEqual(self.req("POST", "/api/missions", '{"demande":"a\\ud800","criteres":["C1 x"]}', **ck)[0], 400)
        with mock.patch("shutil.copytree", side_effect=OSError("disque plein")), self.assertRaises(OSError):
            self.pilot.manager.create("ok", ["C1 x"])
        self.assertEqual(self.pilot.manager.running, 0)
        self.assertEqual(self.req("POST", "/api/missions", {"demande": "ok", "criteres": ["C1 x"]}, **ck)[0], 202)

    def test_connexions_muettes_bornees_puis_fermees(self):
        with mock.patch.object(server, "MAX_CONNECTIONS", 4), mock.patch.object(server, "SOCKET_TIMEOUT", 0.5):
            self.demarrer()
        socks = [socket.create_connection(("127.0.0.1", self.port), timeout=5) for _ in range(10)]
        try:
            for s in socks:
                self.assertEqual(s.recv(1), b"")       # refusée tout de suite, ou fermée après le délai
        finally:
            for s in socks:
                s.close()
        time.sleep(0.1)
        self.assertEqual(self.req("GET", "/api/sante")[0], 200)


if __name__ == "__main__":
    unittest.main()
