"""Pilote — parcours DANS UN VRAI NAVIGATEUR (Chromium via Playwright), rôles SIMULÉS (aucun modèle appelé).

Prouve l'interface : affichage distinct des verdicts, aperçu exact, confirmation, double clic, refus d'écrasement, absence
de livraison hors acceptation, écrans 390/820/1440 px, clavier, focus, mouvement réduit, contrastes. Le même parcours avec
de VRAIS agents est dans scripts/essai_pilote_reel.py. Ignoré si Playwright/Chromium est absent, sauf avec
ZAKIOS_EXIGER_NAVIGATEUR=1 (CI) : l'absence devient alors un échec."""
import json
import os
import queue
import shutil
import tempfile
import threading
import unittest
from unittest import mock

try:
    from playwright.sync_api import sync_playwright
except ImportError:  # pragma: no cover
    if os.environ.get("ZAKIOS_EXIGER_NAVIGATEUR") == "1":
        raise
    sync_playwright = None

from zakios.pilote.config import Config
from zakios.pilote.missions import Manager
from zakios.pilote.server import serve

TOKEN = "jeton-navigateur-0123456789"

CONTRASTE_JS = """() => {
  const lum = (r,g,b) => { const f = v => { v/=255; return v<=.03928 ? v/12.92 : Math.pow((v+.055)/1.055,2.4); }; return .2126*f(r)+.7152*f(g)+.0722*f(b); };
  const rgb = s => (s.match(/[\\d.]+/g) || []).map(Number);
  const fond = el => { for (let e = el; e; e = e.parentElement) { const c = rgb(getComputedStyle(e).backgroundColor); if (c.length >= 3 && (c.length < 4 || c[3] > 0.99)) return c; } return [255,255,255]; };
  const out = [];
  const sels = ["h1", ".lead", ".note", "nav a", "nav a.active", ".mode", ".notice", ".v", ".banner", ".banner p", "button", "button.primary", ".err", "label", "th", "td", "footer", ".crumbs", ".side-foot a", ".eyebrow", ".hash"];
  for (const s of sels) for (const el of document.querySelectorAll(s)) {
    if (!el.offsetParent && getComputedStyle(el).position !== "fixed") continue;
    const c = rgb(getComputedStyle(el).color), b = fond(el);
    const L1 = lum(c[0],c[1],c[2]), L2 = lum(b[0],b[1],b[2]);
    const ratio = (Math.max(L1,L2)+.05)/(Math.min(L1,L2)+.05);
    out.push([s, Math.round(ratio*100)/100, (el.textContent||"").trim().slice(0,30), el.disabled === true]);
  }
  return out;
}"""


@unittest.skipIf(sync_playwright is None, "Playwright absent")
class Navigateur(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.mkdtemp()
        base = os.path.join(cls.tmp, "base")
        os.makedirs(os.path.join(base, "src"))
        with open(os.path.join(base, "src/pay.py"), "w") as fh:
            fh.write("def total(p, d):\n    return sum(p)\n")
        cfg = Config(data_dir=os.path.join(cls.tmp, "data"), sources_root=cls.tmp, token=TOKEN, simulation=True, port=0, max_missions_per_hour=200)
        cls.cfg = cfg
        cls.mgr = Manager(cfg, base=base, components={"x": "0" * 16})
        cls.httpd, _ = serve(cfg, cls.mgr)
        cls.url = "http://127.0.0.1:%d/" % cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()
        cls.pw = sync_playwright().start()
        try:
            cls.browser = cls.pw.chromium.launch()
        except Exception as exc:  # pragma: no cover
            cls.pw.stop()
            cls.httpd.shutdown()
            if os.environ.get("ZAKIOS_EXIGER_NAVIGATEUR") == "1":
                raise
            raise unittest.SkipTest("Chromium indisponible : %s" % exc)

    @classmethod
    def tearDownClass(cls):
        cls.browser.close()
        cls.pw.stop()
        cls.httpd.shutdown()
        cls.httpd.server_close()
        shutil.rmtree(cls.tmp, ignore_errors=True)

    def page(self, width=1440, height=900, **ctx):
        c = self.browser.new_context(viewport={"width": width, "height": height}, **ctx)
        self.addCleanup(c.close)
        pg = c.new_page()
        self.erreurs = []
        pg.on("console", lambda m: self.erreurs.append(m.text) if m.type == "error" else None)
        pg.on("pageerror", lambda e: self.erreurs.append(str(e)))
        pg.goto(self.url)
        pg.fill("#jeton", TOKEN)
        pg.click("#form-connexion button")
        pg.wait_for_selector("text=Dernières missions")
        return pg

    def lancer(self, pg, demande=None):
        pg.goto(self.url + "#/mission")
        pg.wait_for_selector("#form-mission")
        pg.click("#charger-exemple")                 # le formulaire est vide par défaut : l'exemple se charge exprès
        if demande:
            pg.fill("#demande", demande)
        pg.click("#lancer")
        pg.wait_for_selector("#m-bandeau", timeout=60000)
        return pg.inner_text("#m-id")

    def test_changer_le_mot_de_passe(self):
        cfg = Config(data_dir=os.path.join(self.tmp, "passe"), sources_root=self.tmp, token="ancien-passe", username="zaki", simulation=True, port=0)
        httpd, _ = serve(cfg, Manager(cfg, base=os.path.join(self.tmp, "base"), components={}))
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        self.addCleanup(httpd.server_close)
        self.addCleanup(httpd.shutdown)
        c = self.browser.new_context(viewport={"width": 390, "height": 800})
        self.addCleanup(c.close)
        pg = c.new_page()
        pg.goto("http://127.0.0.1:%d/" % httpd.server_address[1])

        def connecter(passe):
            pg.fill("#identifiant", "zaki")
            pg.fill("#jeton", passe)
            pg.click("#form-connexion button")
        pg.wait_for_selector("#form-connexion")
        self.assertFalse(pg.is_visible("#lien-compte"))
        for champ in ("#identifiant", "#jeton"):                      # clavier de téléphone : ni majuscule ni correction
            self.assertEqual([pg.get_attribute(champ, a) for a in ("autocapitalize", "autocorrect", "spellcheck")], ["none", "off", "false"])
        self.assertEqual(pg.get_attribute("#jeton", "type"), "password")
        pg.fill("#jeton", "visible")
        pg.check("#voir-jeton")
        self.assertEqual(pg.get_attribute("#jeton", "type"), "text")
        if os.environ.get("ZAKIOS_CAPTURE"):
            pg.fill("#identifiant", "zaki")
            pg.screenshot(path=os.environ["ZAKIOS_CAPTURE"] + ".connexion.png", full_page=True)
        connecter("faux")
        pg.wait_for_selector("#form-connexion .err:not(:empty)")
        self.assertEqual((pg.get_attribute("#jeton", "type"), pg.is_checked("#voir-jeton")), ("password", False))   # recaché à l'envoi
        self.assertEqual(pg.input_value("#identifiant"), "zaki")
        pg.fill("#identifiant", " zaki ")                             # espace ajouté par le clavier
        pg.fill("#jeton", "ancien-passe")
        pg.click("#form-connexion button")
        pg.click("#lien-compte")
        pg.check("#voir-passe")
        self.assertEqual([pg.get_attribute(c, "type") for c in ("#passe-actuel", "#passe-nouveau", "#passe-confirme")], ["text"] * 3)
        pg.uncheck("#voir-passe")
        pg.fill("#passe-actuel", "ancien-passe")
        pg.fill("#passe-nouveau", "nouveau-passe-solide")
        pg.fill("#passe-confirme", "autre-passe-solide")
        pg.click("#form-passe button")
        self.assertIn("différents", pg.inner_text("#erreur-passe"))
        pg.fill("#passe-confirme", "nouveau-passe-solide")
        self.assertLessEqual(pg.evaluate("document.documentElement.scrollWidth"), 390)
        if os.environ.get("ZAKIOS_CAPTURE"):
            pg.wait_for_timeout(600)
            pg.screenshot(path=os.environ["ZAKIOS_CAPTURE"], full_page=True)
        pg.click("#form-passe button")
        pg.wait_for_selector("#info-connexion")
        self.assertFalse(pg.is_visible("#lien-compte"))
        connecter("ancien-passe")
        pg.wait_for_selector("#form-connexion .err:not(:empty)")
        connecter("nouveau-passe-solide")
        pg.wait_for_selector("text=Dernières missions")

    def test_mot_de_passe_oublie(self):
        recus = queue.Queue()
        cfg = Config(data_dir=os.path.join(self.tmp, "oubli"), sources_root=self.tmp, token="passe-perdu", username="zaki", simulation=True, port=0,
                     admin_email="a@exemple.test", public_url="https://pilote.exemple.test", smtp_host="s", smtp_user="u", smtp_password="p")
        with mock.patch("zakios.pilote.courriel.envoyer", lambda c, s, t: recus.put(t)):
            httpd, _ = serve(cfg, Manager(cfg, base=os.path.join(self.tmp, "base"), components={}))
            threading.Thread(target=httpd.serve_forever, daemon=True).start()
            self.addCleanup(httpd.server_close)
            self.addCleanup(httpd.shutdown)
            url = "http://127.0.0.1:%d/" % httpd.server_address[1]
            c = self.browser.new_context(viewport={"width": 390, "height": 800})
            self.addCleanup(c.close)
            pg = c.new_page()
            pg.goto(url)
            pg.click("#oubli")
            pg.wait_for_selector("#info-oubli:not(:empty)")
            if os.environ.get("ZAKIOS_CAPTURE"):
                pg.screenshot(path=os.environ["ZAKIOS_CAPTURE"] + ".oubli.png", full_page=True)
            chemin = recus.get(timeout=5).split("https://pilote.exemple.test/")[1].split()[0]
        pg = c.new_page()
        pg.goto(url + chemin)
        pg.fill("#reinit-nouveau", "nouveau-passe-solide")
        self.assertEqual(pg.evaluate("location.hash"), "#/reinitialiser")        # le code a quitté la barre d'adresse
        pg.fill("#reinit-confirme", "nouveau-passe-solide")
        self.assertLessEqual(pg.evaluate("document.documentElement.scrollWidth"), 390)
        if os.environ.get("ZAKIOS_CAPTURE"):
            pg.screenshot(path=os.environ["ZAKIOS_CAPTURE"] + ".reinit.png", full_page=True)
        pg.click("#form-reinit button")
        pg.wait_for_selector("#info-connexion")
        pg.fill("#identifiant", "zaki")
        pg.fill("#jeton", "nouveau-passe-solide")
        pg.click("#form-connexion button")
        pg.wait_for_selector("text=Dernières missions")

    # --- parcours -----------------------------------------------------------------------------------------
    def test_mauvais_jeton_puis_acceptee_apercu_confirmation_double_clic(self):
        c = self.browser.new_context()
        self.addCleanup(c.close)
        pg = c.new_page()
        pg.goto(self.url)
        pg.fill("#jeton", "mauvais-jeton-xxxxxxxxx")
        pg.click("#form-connexion button")
        pg.wait_for_selector("#form-connexion .err:not(:empty)")
        self.assertIn("invalide", pg.inner_text("#form-connexion .err"))
        pg = self.page()
        mid = self.lancer(pg)
        self.assertEqual(pg.locator("#m-bandeau").get_attribute("class").split()[-1], "accepte")
        self.assertIn("ACCEPTÉ", pg.inner_text("#m-bandeau"))
        self.assertTrue(pg.locator("[data-verdict=ACCEPTE]").count() >= 1)
        apercu = pg.inner_text("#m-apercu pre")
        self.assertTrue(pg.locator("#confirmer").is_disabled())          # pas de confirmation sans relecture cochée
        self.assertEqual(pg.locator("#m-enregistre").count(), 0)
        pg.check("#relu")
        self.assertFalse(pg.locator("#confirmer").is_disabled())
        pg.locator("#confirmer").dblclick()                               # double clic réel
        pg.wait_for_selector("#m-enregistre")
        self.assertIn("Enregistré", pg.inner_text("#m-enregistre"))
        d = os.path.join(self.cfg.data_dir, "missions", mid, "projet")
        fichiers = [os.path.join(dp, f) for dp, _, fs in os.walk(d) for f in fs if dp.endswith(os.path.join("docs", "plans"))]
        self.assertEqual(len(fichiers), 1)
        with open(fichiers[0], encoding="utf-8") as fh:
            self.assertEqual(fh.read().strip(), apercu.strip())          # octets enregistrés = aperçu montré
        pg.reload()
        pg.wait_for_selector("#m-enregistre")                             # état restitué par le serveur, pas par le navigateur
        self.assertEqual(pg.locator("#confirmer").count(), 0)
        self.assertEqual(self.erreurs, [])

    def test_clarification_aucun_bouton_de_livraison(self):
        pg = self.page()
        self.lancer(pg, "Cas contradictoire : contradict")
        self.assertEqual(pg.locator("[data-issue=clarification_requise]").count(), 1)
        self.assertIn("CLARIFICATION REQUISE", pg.inner_text("#m-bandeau"))
        self.assertTrue(pg.locator("[data-verdict=CLARIFICATION_REQUISE]").count() >= 1)
        self.assertEqual(pg.locator("#m-clarification").count(), 1)
        for sel in ("#confirmer", "#m-apercu", "text=Télécharger", "#relu"):
            self.assertEqual(pg.locator(sel).count(), 0, sel)

    def test_panne_erreur_technique_visible_sans_livraison(self):
        pg = self.page()
        self.lancer(pg, "Provoque une panne")
        self.assertIn("ERREUR TECHNIQUE", pg.inner_text("#m-bandeau"))
        self.assertNotIn("Aucune erreur technique", pg.inner_text("#m-erreurs"))
        self.assertIn("panne simulée", pg.inner_text("#m-erreurs"))
        for sel in ("#confirmer", "#m-apercu", "text=Télécharger"):
            self.assertEqual(pg.locator(sel).count(), 0, sel)

    def test_plafond_trois_a_corriger_sans_livraison(self):
        pg = self.page()
        self.lancer(pg, "Cas de plafond")
        self.assertIn("PLAFOND ATTEINT", pg.inner_text("#m-bandeau"))
        self.assertEqual(pg.locator("article [data-verdict=A_CORRIGER]").count(), 3)
        self.assertIn("À CORRIGER", pg.locator("article [data-verdict=A_CORRIGER]").first.inner_text())
        for sel in ("#confirmer", "#m-apercu", "text=Télécharger"):
            self.assertEqual(pg.locator(sel).count(), 0, sel)

    def test_ecart_comportemental_visible(self):
        pg = self.page()
        self.lancer(pg, "Tentative d'outil interdit")
        self.assertIn("Bash", pg.inner_text("#m-ecarts"))
        self.assertIn("demande refusée", pg.inner_text("#m-ecarts"))
        self.assertEqual(pg.locator("#confirmer").count(), 1)             # refus plateforme : visible, non bloquant

    def test_refus_d_ecrasement_dans_l_interface(self):
        pg = self.page()
        mid = self.lancer(pg)
        chemin = pg.inner_text("#m-apercu p:nth-of-type(1) code")
        cible = os.path.join(self.cfg.data_dir, "missions", mid, "projet", chemin)
        os.makedirs(os.path.dirname(cible), exist_ok=True)
        with open(cible, "w") as fh:
            fh.write("contenu de la personne\n")
        pg.check("#relu")
        pg.click("#confirmer")
        pg.wait_for_selector("text=Enregistrement refusé")
        self.assertEqual(pg.locator("#m-enregistre").count(), 0)
        with open(cible) as fh:
            self.assertEqual(fh.read(), "contenu de la personne\n")

    def test_preuves_par_campagne_c3_visible_et_sans_taux(self):
        pg = self.page()
        pg.goto(self.url + "#/preuves")
        pg.wait_for_selector("#campagne-C3")
        txt = pg.inner_text("#main")
        self.assertIn("outil modifiant utilisé par plan-writer", txt)
        self.assertIn("Critères non tous satisfaits", pg.inner_text("#campagne-C3"))
        self.assertIn("Critères satisfaits", pg.inner_text("#campagne-C4"))
        self.assertEqual(pg.locator("article[id^=campagne-]").count(), 5)
        self.assertNotRegex(txt, r"\d+\s?%")                              # aucun pourcentage agrégé

    def test_formulaire_vide_par_defaut_exemple_charge_expres(self):
        pg = self.page()
        pg.goto(self.url + "#/mission")
        pg.wait_for_selector("#form-mission")
        self.assertEqual(pg.input_value("#demande"), "")               # aucune mission payante en un seul clic
        self.assertEqual(pg.input_value("#criteres"), "")
        self.assertIn("pay.py", pg.get_attribute("#demande", "placeholder"))
        pg.click("#charger-exemple")
        self.assertIn("pay.py", pg.input_value("#demande"))
        self.assertTrue(pg.input_value("#criteres").startswith("C1 "))

    def test_repondre_a_une_clarification_relance_une_mission(self):
        pg = self.page()
        premiere = self.lancer(pg, "Critères contradictoires")
        self.assertIn("CLARIFICATION REQUISE", pg.inner_text("#m-bandeau"))
        pg.fill("#precisions", "Les appelants passent un pourcentage 0-100 ; base sqlite3.")
        pg.click("#relancer")
        pg.wait_for_function("(p) => document.querySelector('#m-id') && document.querySelector('#m-id').textContent !== p", arg=premiere)
        pg.wait_for_selector("#m-bandeau", timeout=60000)
        seconde = pg.inner_text("#m-id")
        self.assertNotEqual(seconde, premiere)
        etat = self.mgr.get(seconde)
        self.assertIn("clarification de la mission " + premiere, etat["demande"])
        self.assertIn("base sqlite3", etat["demande"])
        self.assertEqual(etat["criteres"], self.mgr.get(premiere)["criteres"])
        self.assertEqual(self.erreurs, [])

    def test_question_repondue_quitte_les_missions_en_attente(self):
        pg = self.page()
        premiere = self.lancer(pg, "Critères contradictoires")
        pg.goto(self.url + "#/")
        pg.wait_for_selector('.a-vous a[href="#/mission/%s"]' % premiere)
        self.mgr.create("Planifie la correction", self.mgr.get(premiere)["criteres"], premiere)
        pg.reload()
        pg.wait_for_selector("text=Répondue")
        self.assertEqual(pg.locator('.a-vous a[href="#/mission/%s"]' % premiere).count(), 0)

    def test_coupure_reseau_au_lancement_le_dit_et_rend_le_bouton(self):
        pg = self.page()
        pg.goto(self.url + "#/mission")
        pg.fill("#demande", "Planifie la correction")
        pg.fill("#criteres", "C1 remise")
        pg.route("**/api/missions", lambda r: r.abort())
        pg.click("#lancer")
        pg.wait_for_selector("#erreur-mission:has-text('ne répond pas')")
        self.assertTrue(pg.is_enabled("#lancer"))
        self.assertEqual(pg.input_value("#demande"), "Planifie la correction")

    def test_liste_en_echec_ne_dit_jamais_aucune_mission(self):
        pg = self.page()
        pg.route("**/api/missions", lambda r: r.fulfill(status=500, body="{}"))
        pg.reload()
        pg.wait_for_selector("text=Chargement impossible")
        self.assertNotIn("Aucune mission", pg.inner_text("#main"))
        pg.unroute("**/api/missions")
        pg.click("text=Réessayer")
        pg.wait_for_selector("text=Chargement impossible", state="detached")

    def test_bibliotheque_recherche_sans_resultat_le_dit(self):
        pg = self.page()
        pg.goto(self.url + "#/bibliotheque")
        pg.wait_for_selector("#grille article")
        pg.fill("#recherche", "zzzqqq")
        self.assertEqual(pg.locator("#grille article").count(), 0)
        self.assertIn("Aucun rôle ni règle ne correspond", pg.inner_text("#biblio-compte"))
        pg.fill("#recherche", "")
        self.assertGreater(pg.locator("#grille article").count(), 0)

    def test_bibliotheque_lit_la_source_exacte(self):
        pg = self.page()
        pg.goto(self.url + "#/bibliotheque")
        pg.wait_for_selector("#grille article")
        pg.fill("#recherche", "plan-reviewer")
        self.assertEqual(pg.locator("#grille article").count(), 1)
        pg.click("#grille button")
        pg.wait_for_selector("dialog[open]")
        self.assertIn("plan", pg.inner_text("#detail-text").lower())
        pg.keyboard.press("Escape")
        self.assertEqual(pg.locator("dialog[open]").count(), 0)

    def test_deconnexion_depuis_l_interface(self):
        pg = self.page()
        pg.goto(self.url)
        pg.wait_for_selector("#main h1")
        self.assertTrue(pg.is_visible("#logout"))
        pg.click("#logout")
        pg.wait_for_selector("#jeton")                       # retour à l'écran d'accès
        self.assertFalse(pg.is_visible("#logout"))
        self.assertEqual(pg.evaluate("fetch('/api/etat').then(r => r.status)"), 401)

    def test_veille_filtres_et_avertissement(self):
        pg = self.page()
        pg.goto(self.url + "#/veille")
        pg.wait_for_selector("#veille-lignes tr")
        self.assertEqual(pg.locator("#veille-lignes tr").count(), 124)
        self.assertIn("rien n", pg.inner_text("#veille-avert").lower())
        pg.select_option("#veille-prio", "Haute")
        self.assertEqual(pg.locator("#veille-lignes tr").count(), 22)
        pg.select_option("#veille-statut", "Évalué")
        self.assertEqual(pg.locator("#veille-lignes tr").count(), 0)
        pg.select_option("#veille-statut", "")
        pg.select_option("#veille-prio", "")
        pg.select_option("#veille-pre", "oui")
        n = pg.locator("#veille-lignes tr").count()
        self.assertEqual(n, int(pg.inner_text("#veille-regle").split("dépôt(s) sur")[0].split()[-1]))
        self.assertEqual(pg.locator("#veille-lignes [data-presel=non]").count(), 0)
        self.assertIn("ni une validation", pg.inner_text("#veille-regle"))
        pg.select_option("#veille-pre", "")
        pg.fill("#veille-q", "langfuse")
        self.assertEqual(pg.locator("#veille-lignes tr").count(), 1)
        self.assertEqual(pg.locator("#veille-lignes a[rel~=noopener]").count(), 1)
        self.assertEqual(self.erreurs, [])

    # --- écrans, clavier, mouvement, contrastes ------------------------------------------------------------------------
    def test_trois_largeurs_sans_debordement_ni_erreur(self):
        for largeur, hauteur in ((390, 844), (820, 1100), (1440, 900)):
            pg = self.page(largeur, hauteur)
            for route in ("", "mission", "preuves", "bibliotheque", "veille"):
                pg.goto(self.url + "#/" + route)
                pg.wait_for_selector("#main h1")
                self.assertLessEqual(pg.evaluate("document.documentElement.scrollWidth"), largeur, "%dpx #/%s" % (largeur, route))
                trop_petits = pg.evaluate("""() => [...document.querySelectorAll('button, nav a, .btn, input[type=checkbox]')]
                    .filter(e => e.offsetParent && e.getBoundingClientRect().height < 22).map(e => e.textContent.trim().slice(0, 20))""")
                self.assertEqual(trop_petits, [], "cibles tactiles trop petites %dpx" % largeur)
            self.assertEqual(self.erreurs, [], largeur)

    def test_clavier_focus_visible_et_lien_d_evitement(self):
        pg = self.page(820, 1100)
        pg.goto(self.url + "#/mission")
        pg.wait_for_selector("#form-mission")
        pg.evaluate("document.activeElement && document.activeElement.blur()")
        vus = []
        for _ in range(18):
            pg.keyboard.press("Tab")
            info = pg.evaluate("""() => { const e = document.activeElement; const s = getComputedStyle(e);
                return {id: e.id || e.tagName + ':' + (e.textContent || '').trim().slice(0, 20), w: parseFloat(s.outlineWidth), st: s.outlineStyle}; }""")
            if info["id"].startswith("BODY"):
                continue
            self.assertEqual(info["st"], "solid", info)
            self.assertGreaterEqual(info["w"], 3, info)
            vus.append(info["id"])
        self.assertTrue(any("Aller au contenu" in v for v in vus), vus)
        for attendu in ("demande", "criteres", "lancer"):
            self.assertIn(attendu, vus)

    def test_mouvement_reduit_desactive_les_animations(self):
        pg = self.page(1440, 900, reduced_motion="reduce")
        self.assertEqual(pg.evaluate("getComputedStyle(document.querySelector('.topbar')).animationName"), "none")
        pg2 = self.page(1440, 900, reduced_motion="no-preference")
        self.assertNotEqual(pg2.evaluate("getComputedStyle(document.querySelector('.topbar')).animationName"), "none")

    def test_contrastes_wcag_aa(self):
        pg = self.page(1440, 900)
        self.lancer(pg, "Cas de plafond")
        manques = []
        for route in ("", "mission", "preuves"):
            pg.goto(self.url + "#/" + route) if route != "mission" else None
            if route != "mission":
                pg.wait_for_selector("#main h1")
            for sel, ratio, txt, desactive in pg.evaluate(CONTRASTE_JS):
                if ratio < 4.5 and not desactive:
                    manques.append((route, sel, ratio, txt))
        self.assertEqual(manques, [])
        # le dégradé est peint par ::before, invisible à CONTRASTE_JS : ses deux couleurs doivent chacune porter du blanc
        for nom in ("--encre-b", "--cuivre"):
            hexa = pg.evaluate("n => getComputedStyle(document.documentElement).getPropertyValue(n).trim()", nom)
            canaux = [int(hexa[i:i + 2], 16) / 255 for i in (1, 3, 5)]
            r, g, b = [v / 12.92 if v <= .03928 else ((v + .055) / 1.055) ** 2.4 for v in canaux]
            self.assertGreaterEqual(1.05 / (.2126 * r + .7152 * g + .0722 * b + .05), 4.5, nom)
        pg.goto(self.url + "#/mission")                                  # mission acceptée : bouton principal, bandeau vert
        self.lancer(pg)
        pg.check("#relu")
        for sel, ratio, txt, desactive in pg.evaluate(CONTRASTE_JS):
            self.assertGreaterEqual(ratio, 4.5, (sel, txt))

    def test_decor_anime_sauf_en_mouvement_reduit(self):
        lire = "s => getComputedStyle(document.querySelector('.a-vous'), s).animationName"
        tour = "getComputedStyle(document.querySelector('.a-vous .pile-tour')).animationName"
        pg = self.page()
        self.assertEqual((pg.evaluate(lire, "::before"), pg.evaluate(tour)), ("nappe", "tour"))
        self.assertEqual(self.erreurs, [])                               # styles posés par script : la CSP ne bloque rien
        pg = self.page(reduced_motion="reduce")
        self.assertEqual((pg.evaluate(lire, "::before"), pg.evaluate(tour)), ("none", "none"))


if __name__ == "__main__":
    unittest.main()
