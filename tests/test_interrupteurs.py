"""Interrupteurs ZAKIOS_ENVOIS et ZAKIOS_PLANIFIE : coupés par défaut, allumés seulement par « on »."""
import os
import subprocess
import tempfile
import unittest
from unittest import mock

from zakios import interrupteurs as I

REPO = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


class Interrupteurs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.mkdtemp()
        self.absent = os.path.join(self.tmp, "absent.env")

    def ecrire(self, texte):
        p = os.path.join(self.tmp, ".env")
        with open(p, "w", encoding="utf-8") as fh:
            fh.write(texte)
        return p

    def test_coupes_par_defaut(self):
        self.assertEqual(I.etat({}, self.absent), {I.ENVOIS: False, I.PLANIFIE: False})

    def test_seule_la_valeur_on_allume(self):
        for val, attendu in (("on", True), ("ON", True), (" On ", True), ("off", False), ("", False),
                             ("1", False), ("true", False), ("oui", False), ("yes", False), ("onn", False)):
            with self.subTest(val=val):
                self.assertIs(I.autorise(I.ENVOIS, {I.ENVOIS: val}, self.absent), attendu)

    def test_interrupteurs_independants(self):
        st = I.etat({I.ENVOIS: "on"}, self.absent)
        self.assertTrue(st[I.ENVOIS])
        self.assertFalse(st[I.PLANIFIE])

    def test_lecture_du_fichier_env(self):
        p = self.ecrire("# commentaire\nexport ZAKIOS_PLANIFIE=\"on\"\nZAKIOS_ENVOIS=off\nligne sans egal\n")
        self.assertEqual(I.etat({}, p), {I.ENVOIS: False, I.PLANIFIE: True})

    def test_environnement_prioritaire_sur_fichier(self):
        p = self.ecrire("ZAKIOS_ENVOIS=on\n")
        self.assertFalse(I.autorise(I.ENVOIS, {I.ENVOIS: "off"}, p))
        self.assertTrue(I.autorise(I.ENVOIS, {}, p))

    def test_chemin_du_fichier_par_variable(self):
        p = self.ecrire("ZAKIOS_ENVOIS=on\n")
        self.assertTrue(I.autorise(I.ENVOIS, {"ZAKIOS_ENV_FILE": p}))

    def test_envoi_refuse_quand_coupe(self):
        """Critère d'acceptation A4 : un envoi tenté avec l'interrupteur coupé est refusé et n'a pas lieu."""
        envoyes = []

        @I.garde(I.ENVOIS)
        def envoyer(msg):
            envoyes.append(msg)
            return "envoyé"

        with mock.patch.dict(os.environ, {I.ENVOIS: "off", "ZAKIOS_ENV_FILE": self.absent}):
            with self.assertRaises(I.Bloque) as ctx:
                envoyer("bonjour")
        self.assertEqual(envoyes, [])
        self.assertIn("ZAKIOS_ENVOIS est coupé", str(ctx.exception))
        self.assertIsInstance(ctx.exception, PermissionError)
        with mock.patch.dict(os.environ, {I.ENVOIS: "on", "ZAKIOS_ENV_FILE": self.absent}):
            self.assertEqual(envoyer("bonjour"), "envoyé")
        self.assertEqual(envoyes, ["bonjour"])

    def test_execution_planifiee_refusee_quand_coupe(self):
        lances = []

        @I.garde(I.PLANIFIE)
        def lancer_agent():
            lances.append(1)

        with mock.patch.dict(os.environ, {"ZAKIOS_ENV_FILE": self.absent}, clear=False):
            os.environ.pop(I.PLANIFIE, None)
            with self.assertRaises(I.Bloque):
                lancer_agent()
        self.assertEqual(lances, [])

    def test_etat_lu_a_chaque_appel(self):
        @I.garde(I.ENVOIS)
        def f():
            return 1

        with mock.patch.dict(os.environ, {I.ENVOIS: "on", "ZAKIOS_ENV_FILE": self.absent}):
            self.assertEqual(f(), 1)
            os.environ[I.ENVOIS] = "off"
            with self.assertRaises(I.Bloque):
                f()

    def test_nom_inconnu_refuse(self):
        with self.assertRaises(ValueError):
            I.autorise("ZAKIOS_TOUT", {}, self.absent)
        with self.assertRaises(ValueError):
            I.garde("ZAKIOS_TOUT")

    def test_env_jamais_commite(self):
        r = subprocess.run(["git", "-C", REPO, "check-ignore", "-q", ".env"], capture_output=True)
        if r.returncode == 128:
            self.skipTest("pas un dépôt git")
        self.assertEqual(r.returncode, 0, ".env doit être ignoré par git")
