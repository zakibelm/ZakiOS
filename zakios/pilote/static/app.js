"use strict";
// Le navigateur n'applique AUCUNE règle de coordination : verdicts, issue, livraison possible, aperçu et enregistrement
// viennent exclusivement du serveur. Tout texte venant du serveur est inséré avec textContent (jamais de balisage injecté).
const $ = (s) => document.querySelector(s);
const HDR = {"X-Zakios-Pilote": "1", "Content-Type": "application/json"};
const REDUIT = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let timer = null, MODE = "reel", ROUTE_ID = 0, OUBLI = false;
// Texte en cours de saisie, gardé en mémoire de page seulement (rien dans le stockage du navigateur) et effacé à la déconnexion.
const BROUILLON = {demande: "", criteres: ""};
const oublierBrouillon = () => { BROUILLON.demande = BROUILLON.criteres = ""; VU.id = null; };
const VU = {id: null, pas: 0};      // dernière étape montrée d'une mission : l'animation part de là
const GRAND = () => window.matchMedia("(min-width:768px)").matches;

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === "class") e.className = v; else if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn); else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
// Réseau coupé : status 0 (au lieu d'une exception qui laissait le bouton bloqué, sans message).
async function api(path, opts) {
  let r; try { r = await fetch(path, Object.assign({headers: HDR, credentials: "same-origin"}, opts || {})); } catch (_) { return {ok: false, status: 0, data: null}; }
  let data = null; try { data = await r.json(); } catch (_) { /* non JSON */ }
  return {ok: r.ok, status: r.status, data};
}
const COUPURE = "Le serveur ne répond pas. Vérifiez votre connexion, puis réessayez.";
const echec = (r, defaut) => r.status === 0 ? COUPURE : (r.data && r.data.erreur) || defaut || "échec (" + r.status + ")";
const post = (p, body) => api(p, {method: "POST", body: JSON.stringify(body)});
// Icônes : symboles de index.html ; l'espace de noms est lu dans la page.
function ico(nom, classe) {
  const ns = $("#icones").namespaceURI, svg = document.createElementNS(ns, "svg"), use = document.createElementNS(ns, "use");
  svg.setAttribute("class", "ico" + (classe ? " " + classe : "")); svg.setAttribute("aria-hidden", "true"); use.setAttribute("href", "#i-" + nom); svg.append(use);
  return svg;
}
// Décor en volume : une pile de feuilles qui tourne. Le décalage (--t) reprend le mouvement où il en était quand un écran est redessiné.
const enPhase = (e) => { e.style.setProperty("--t", -(performance.now() / 1000).toFixed(2) + "s"); return e; };
const pile = () => enPhase(h("div", {class: "pile", "aria-hidden": "true"}, h("div", {class: "pile-tour"}, h("i"), h("i"), h("i"), h("i", {class: "dessus"}, ico("ok")))));
// Les cartes et la pile s'inclinent vers la souris (souris seulement, jamais en mouvement réduit).
if (!REDUIT && window.matchMedia("(hover:hover) and (pointer:fine)").matches) {
  let penche = null;
  const droit = () => { if (penche) { penche.style.removeProperty("--rx"); penche.style.removeProperty("--ry"); penche = null; } };
  document.addEventListener("pointermove", (ev) => {
    const e = ev.target.closest ? ev.target.closest(".a-vous .attente-liste li, .banner") : null;
    if (e !== penche) droit();
    if (!e) return;
    const b = e.getBoundingClientRect(); penche = e;
    e.style.setProperty("--ry", ((ev.clientX - b.left) / b.width * 10 - 5).toFixed(1) + "deg");
    e.style.setProperty("--rx", (5 - (ev.clientY - b.top) / b.height * 10).toFixed(1) + "deg");
  });
  document.documentElement.addEventListener("pointerleave", droit);
}
const remplir = (e, ...kids) => e.replaceChildren(...kids.filter(Boolean));
// Un chargement raté se dit et se retente ; il ne ressemble jamais à une liste vide.
function impossible(quoi, recommencer) {
  return h("div", {class: "impossible", role: "alert"}, ico("erreur"), h("div", {}, h("strong", {}, "Chargement impossible"), h("p", {}, quoi)),
    h("button", {type: "button", class: "btn", on: {click: recommencer}}, "Réessayer"));
}
const raison = (r) => r.status === 0 ? COUPURE : "Le serveur a répondu par une erreur (" + r.status + ").";

// ---- verdicts : icône + texte + couleur (jamais la couleur seule) ----------------------------------------------------
const VERDICT = {ACCEPTE: ["ok", "ACCEPTÉ"], A_CORRIGER: ["corriger", "À CORRIGER"], CLARIFICATION_REQUISE: ["question", "CLARIFICATION REQUISE"]};
const ISSUE = {
  accepte: ["ok", "ACCEPTÉ", "Le relecteur a validé le plan. Rien n'est enregistré avant votre confirmation explicite."],
  clarification_requise: ["question", "CLARIFICATION REQUISE", "Une décision de votre part est nécessaire. Aucune livraison n'est proposée."],
  plafond_atteint: ["plafond", "PLAFOND ATTEINT", "Trois plans ont été refusés (À CORRIGER). Aucune livraison n'est proposée."],
  erreur_technique: ["erreur", "ERREUR TECHNIQUE", "La mission s'est arrêtée sur un dysfonctionnement. Aucune livraison n'est proposée."]};
const vbadge = (v) => { const [i, t] = VERDICT[v] || ["encours", "SANS REVUE"]; return h("span", {class: "v " + (v || "neutre"), "data-verdict": v || "aucun"}, ico(i), t); };
const ibadge = (k) => { const [i, t] = ISSUE[k]; return h("span", {class: "v " + k, "data-issue": k}, ico(i), t); };

// ---- routage ---------------------------------------------------------------------------------------------------------
const CRUMB = {dashboard: "Accueil", mission: "Atelier", preuves: "Preuves", bibliotheque: "Bibliothèque", veille: "Veille", compte: "Mot de passe", reinitialiser: "Mot de passe oublié"};
function parse() {
  const p = location.hash.replace(/^#\/?/, "").split("/");
  return {page: ["mission", "preuves", "bibliotheque", "veille", "compte", "reinitialiser"].includes(p[0]) ? p[0] : "dashboard", id: p[1] || ""};
}
async function route() {
  clearTimeout(timer); const my = ++ROUTE_ID;
  menuPlus(false);
  const {page, id} = parse();
  const main = $("#main");
  document.querySelectorAll("#nav a[data-nav]").forEach((a) => { const on = a.dataset.nav === page; a.classList.toggle("active", on); on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"); });
  $("#nav-plus").classList.toggle("active", page === "bibliotheque" || page === "veille");
  $("#crumb").textContent = CRUMB[page];
  document.title = CRUMB[page] + " — ZakiOS";
  const s = await api("/api/sante");          // sonde non authentifiée : évite une erreur 401 dans la console avant connexion
  if (my !== ROUTE_ID) return;
  if (s.status === 0 || s.status >= 500) { document.body.className = document.body.className || "attente"; return main.replaceChildren(h("h1", {}, CRUMB[page]), impossible(raison(s), route)); }
  document.body.className = s.data && s.data.connecte ? "dedans" : "dehors";      // avant connexion, aucun menu : rien n'y est accessible
  modeBadge(s.data || {});
  $("#logout").hidden = !(s.data && s.data.connecte);
  $("#lien-compte").hidden = !(s.data && s.data.connecte && s.data.login_mode === "credentials");
  OUBLI = !!(s.data && s.data.oubli);
  if (page === "reinitialiser" && OUBLI) return reinitialiser(main, id);
  if (!(s.data && s.data.connecte)) return connexion(main, s.data && s.data.login_mode);
  const e = await api("/api/etat");
  if (my !== ROUTE_ID) return;
  if (!e.ok && e.status !== 401) return main.replaceChildren(h("h1", {}, CRUMB[page]), impossible(raison(e), route));
  if (!e.ok) { document.body.className = "dehors"; return connexion(main); }
  MODE = e.data.mode; modeBadge(e.data);
  main.replaceChildren();
  const root = h("div", {class: "page p-" + page});
  main.append(root);
  if (page === "dashboard") await dashboard(root, my);
  else if (page === "mission") await mission(root, e.data, id, my);
  else if (page === "preuves") await charger(root, my, "/api/campagnes", "Preuves par campagne", preuves);
  else if (page === "veille") await charger(root, my, "/api/veille", "Veille outils", veille);
  else if (page === "compte") compte(root, s.data.login_mode);
  else if (page === "bibliotheque") await charger(root, my, "/api/bibliotheque", "Bibliothèque", bibliotheque);
  else location.hash = "#/";
  if (my !== ROUTE_ID) return;
  main.focus({preventScroll: true});
}
function modeBadge(d) {
  const m = $("#mode");
  if (!d.mode) { m.className = "mode"; m.textContent = ""; m.hidden = true; return; }   // non connecté : le serveur ne révèle pas le mode
  m.hidden = false; m.className = "mode " + d.mode;
  m.textContent = d.mode === "simulation" ? "SIMULATION — aucun modèle n'est appelé" : "Mode réel — appels à de vrais agents";
}
const intro = (title, lead) => h("header", {class: "tete"}, h("h1", {}, title), lead ? h("p", {class: "lead"}, lead) : null);
const modeNotice = () => h("p", {class: "note", role: "note"}, MODE === "simulation"
  ? [h("strong", {}, "Mode simulation. "), "Les rôles sont simulés : aucun modèle n'est appelé et les résultats ne prouvent rien sur les vrais agents."]
  : [h("strong", {}, "Appels réels. "), "Les agents sont de vrais appels à Claude (outils Read, Glob, Grep). Rien n'est écrit dans un projet réel : chaque mission s'exécute dans une copie jetable."]);

// ---- connexion -------------------------------------------------------------------------------------------------------
// Case « Afficher » : bascule les champs donnés ; `masquer` les recache (à l'envoi, pour ne pas laisser le secret lisible).
function afficherSecret(id, texte, champs) {
  const cb = h("input", {type: "checkbox", id});
  const regler = () => champs.forEach((c) => { c.type = cb.checked ? "text" : "password"; });
  cb.addEventListener("change", regler);
  return {ligne: h("label", {class: "check u-souvenir", for: id}, cb, texte), masquer: () => { cb.checked = false; regler(); }};
}
// Les claviers de téléphone ajoutent une majuscule, une correction ou un espace : tout cela ferait échouer la connexion.
const SAISIE_EXACTE = {autocapitalize: "none", autocorrect: "off", spellcheck: "false"};
function connexion(main, loginMode, info) {
  const credMode = loginMode === "credentials";
  const err = h("p", {class: "err", role: "alert"});
  const inp = h("input", {id: "jeton", type: "password", autocomplete: "current-password", required: true, ...SAISIE_EXACTE});
  const inpUser = credMode ? h("input", {id: "identifiant", type: "text", autocomplete: "username", required: true, ...SAISIE_EXACTE}) : null;
  const voir = afficherSecret("voir-jeton", credMode ? "Afficher le mot de passe" : "Afficher le jeton", [inp]);
  const cbSouvenir = h("input", {type: "checkbox", id: "souvenir"});
  const btn = h("button", {type: "submit"}, "Entrer");
  const fields = credMode
    ? [h("label", {for: "identifiant"}, "Identifiant"), inpUser, h("label", {for: "jeton"}, "Mot de passe"), inp]
    : [h("label", {for: "jeton"}, "Jeton d'accès"), inp];
  remplir(main, pile(), h("div", {class: "acces"}, h("h1", {}, "Accès au pilote"), info ? h("p", {class: "notice", role: "status", id: "info-connexion"}, info) : null,
    h("p", {class: "lead"}, credMode ? "Ce pilote est privé : saisissez vos identifiants." : "Ce pilote est privé : saisissez le jeton d'accès."),
    h("form", {id: "form-connexion", on: {submit: async (ev) => {
      ev.preventDefault();
      const jeton = inp.value; inp.value = ""; voir.masquer(); err.textContent = "";
      const identifiant = credMode ? inpUser.value.trim() : undefined;
      const body = Object.assign(credMode ? {identifiant, jeton} : {jeton}, {souvenir: cbSouvenir.checked});
      btn.disabled = true;
      const r = await post("/api/connexion", body);   // « se souvenir » = cookie de session longue (HttpOnly), jamais le mot de passe
      btn.disabled = false;
      if (r.ok) route();
      else { err.textContent = echec(r, "échec de connexion"); }
    }}}, ...fields, voir.ligne,
    h("label", {class: "check u-souvenir", for: "souvenir"}, cbSouvenir, "Se souvenir sur cet appareil (30 jours)"),
    h("p", {class: "actions"}, btn), err),
    credMode && OUBLI ? motDePasseOublie() : null, methode()));
  (inpUser || inp).focus();
}

// Ce que fait l'outil, dit avant d'entrer : les quatre étapes, dans l'ordre.
function methode() {
  return h("aside", {class: "methode", "aria-label": "La méthode"}, h("ol", {class: "voie"}, [["redacteur", "Rédacteur", "écrit le plan"], ["relecteur", "Relecteur", "le relit à part"], ["verdict", "Verdict", "accepté ou renvoyé"], ["enregistre", "Enregistré", "si vous confirmez"]]
    .map(([i, t, x]) => h("li", {class: "gare"}, h("span", {class: "rond"}, ico(i)), h("b", {}, t), h("small", {}, x)))));
}
function motDePasseOublie() {
  const info = h("p", {class: "note", role: "status", id: "info-oubli"});
  const btn = h("button", {type: "button", class: "lien", id: "oubli", on: {click: async () => {
    btn.disabled = true;
    const r = await post("/api/mot-de-passe-oublie", {});
    btn.disabled = r.ok;
    info.textContent = r.ok ? "Un lien valable 30 minutes a été demandé pour l'adresse de l'administrateur. Pensez à regarder les indésirables."
      : echec(r);
  }}}, "Mot de passe oublié ?");
  return h("div", {class: "oubli"}, btn, info);
}
function reinitialiser(main, code) {
  history.replaceState(null, "", "#/reinitialiser");       // le code ne reste ni dans la barre d'adresse ni dans l'historique
  const err = h("p", {class: "err", role: "alert", id: "erreur-reinit"});
  const champ = (id) => h("input", {id, type: "password", autocomplete: "new-password", required: true, minlength: "12", maxlength: "200", ...SAISIE_EXACTE});
  const nouveau = champ("reinit-nouveau"), confirme = champ("reinit-confirme");
  const voir = afficherSecret("voir-reinit", "Afficher les mots de passe", [nouveau, confirme]);
  const btn = h("button", {type: "submit"}, "Enregistrer le mot de passe");
  remplir(main, pile(), h("div", {class: "acces"}, h("h1", {}, "Choisir un nouveau mot de passe"),
    h("p", {class: "lead"}, "Toutes les sessions seront fermées, sur tous vos appareils."),
    h("form", {id: "form-reinit", on: {submit: async (ev) => {
      ev.preventDefault(); if (btn.disabled) return; err.textContent = "";
      if (nouveau.value !== confirme.value) { err.textContent = "Les deux mots de passe sont différents."; confirme.focus(); return; }
      btn.disabled = true; voir.masquer();
      const r = await post("/api/reinitialiser", {code, nouveau: nouveau.value});
      btn.disabled = false;
      if (!r.ok) { err.textContent = echec(r); return; }
      motDePasseChange();
    }}},
    h("label", {for: "reinit-nouveau"}, "Nouveau mot de passe (12 caractères minimum)"), nouveau,
    h("label", {for: "reinit-confirme"}, "Confirmer le nouveau mot de passe"), confirme, voir.ligne,
    h("p", {class: "actions"}, btn), err), h("p", {}, h("a", {href: "#/"}, "Retour à la connexion"))));
  nouveau.focus();
}
function motDePasseChange() {
  history.replaceState(null, "", "#/"); oublierBrouillon(); document.body.className = "dehors";
  $("#logout").hidden = $("#lien-compte").hidden = true; modeBadge({}); $("#crumb").textContent = CRUMB.dashboard;
  connexion($("#main"), "credentials", "Mot de passe changé. Reconnectez-vous avec le nouveau.");
}

// ---- mot de passe ----------------------------------------------------------------------------------------------------
function compte(root, loginMode) {
  root.append(intro("Changer le mot de passe", "Toutes les sessions seront fermées, sur tous vos appareils. Vous vous reconnecterez avec le nouveau."));
  if (loginMode !== "credentials") { root.append(h("p", {class: "note"}, "Ce pilote utilise un jeton : il se change sur le serveur.")); return; }
  const err = h("p", {class: "err", role: "alert", id: "erreur-passe"});
  const champ = (id, auto, min) => h("input", {id, type: "password", autocomplete: auto, required: true, maxlength: "200", minlength: min, ...SAISIE_EXACTE});
  const actuel = champ("passe-actuel", "current-password"), nouveau = champ("passe-nouveau", "new-password", "12"), confirme = champ("passe-confirme", "new-password", "12");
  const voir = afficherSecret("voir-passe", "Afficher les mots de passe", [actuel, nouveau, confirme]);
  const btn = h("button", {type: "submit"}, "Changer le mot de passe");
  root.append(h("form", {id: "form-passe", class: "etroit", on: {submit: async (ev) => {
      ev.preventDefault(); if (btn.disabled) return; err.textContent = "";
      if (nouveau.value !== confirme.value) { err.textContent = "Les deux nouveaux mots de passe sont différents."; confirme.focus(); return; }
      btn.disabled = true; voir.masquer();
      const r = await post("/api/mot-de-passe", {actuel: actuel.value, nouveau: nouveau.value});
      btn.disabled = false;
      if (r.status === 401) return route();
      if (!r.ok) { err.textContent = echec(r); return; }
      motDePasseChange();
    }}},
    h("label", {for: "passe-actuel"}, "Mot de passe actuel"), actuel,
    h("label", {for: "passe-nouveau"}, "Nouveau mot de passe (12 caractères minimum)"), nouveau,
    h("label", {for: "passe-confirme"}, "Confirmer le nouveau mot de passe"), confirme, voir.ligne,
    h("p", {class: "actions"}, btn), err));
  actuel.focus();
}

// ---- vue d'ensemble --------------------------------------------------------------------------------------------------
function tempsRelatif(iso) {
  if (!iso) return "";
  const diff = Math.round((Date.now() - new Date(iso)) / 1000);
  if (diff < 60) return "à l'instant";
  if (diff < 3600) return "il y a " + Math.round(diff / 60) + " min";
  if (diff < 86400) return "il y a " + Math.round(diff / 3600) + " h";
  return "il y a " + Math.round(diff / 86400) + " j";
}
const quand = (iso) => h("time", {datetime: iso, title: new Date(iso).toLocaleString("fr-CA")}, tempsRelatif(iso));
// Titre d'une mission = la demande ; les précisions ajoutées après une clarification sont signalées, pas mélangées au titre.
const SUITE = "\n\nPrécisions apportées après la clarification";
const titre = (d) => (d || "Mission sans texte").split(SUITE)[0].trim();
const precisee = (d) => (d || "").includes(SUITE) ? "avec vos précisions · " : "";
const lienMission = (m) => h("a", {href: "#/mission/" + m.id}, titre(m.demande) + ((m.demande || "").length >= 140 && !precisee(m.demande) ? "…" : ""));
const secondes = (m) => h("p", {class: "second"}, precisee(m.demande), h("code", {}, m.id), " · ", quand(m.cree_le));
const attendVous = (m) => (m.etat_final === "clarification_requise" && !m.repondue) || (m.etat_final === "accepte" && !m.livre);

async function dashboard(root, my) {
  const haut = h("section", {class: "a-vous", "aria-label": "À vous"}), liste = h("section", {class: "dernieres", "aria-labelledby": "t-dernieres"});
  const dem = h("textarea", {id: "accueil-demande", rows: "3", maxlength: String(MAX_DEMANDE), required: true, placeholder: "Ex. : planifie la correction de la remise dans src/pay.py"});
  dem.value = BROUILLON.demande;
  dem.addEventListener("input", () => { BROUILLON.demande = dem.value; });
  // Aucun lancement ici : les critères sont obligatoires, la demande est seulement reprise dans l'atelier.
  await rafraichir(haut, liste, my);          // la liste d'abord : la zone de saisie ne saute pas quand elle arrive
  if (my !== ROUTE_ID) return;
  root.append(haut, h("form", {id: "form-accueil", class: "composer", on: {submit: (ev) => { ev.preventDefault(); if (!dem.value.trim()) return dem.focus(); BROUILLON.demande = dem.value; location.hash = "#/mission"; }}},
    h("label", {for: "accueil-demande"}, "Que faut-il planifier ?"), dem,
    h("div", {class: "pied"}, h("span", {class: "note"}, "Rien ne part encore : l'atelier vous demandera les critères."), h("button", {type: "submit"}, "Fixer les critères", ico("fleche")))), liste);
}
async function rafraichir(haut, liste, my) {
  const l = await api("/api/missions");
  if (my !== ROUTE_ID) return;
  const encore = () => rafraichir(haut, liste, my);
  const tete = h("div", {class: "titre-liste"}, h("h2", {id: "t-dernieres"}, "Dernières missions"), h("a", {class: "lien", href: "#/mission"}, "Nouvelle mission"));
  if (!l.ok || !l.data || !l.data.missions) {
    haut.replaceChildren(h("h1", {}, "Vos missions"), h("p", {class: "lead"}, "Leur état n'a pas pu être lu."));
    return liste.replaceChildren(tete, impossible(raison(l), encore));
  }
  const ms = l.data.missions, attente = ms.filter(attendVous), enCours = ms.filter((m) => m.statut === "en_cours");
  const ligne = (m) => { const q = m.etat_final === "clarification_requise"; return h("li", {class: q ? "question" : "plan"}, ico(q ? "question" : "ok"),
    h("div", {}, lienMission(m), secondes(m)), h("span", {class: "acte"}, q ? "Répondre à la question" : "Relire et enregistrer", ico("fleche"))); };
  remplir(haut, pile(), h("h1", {}, attente.length > 1 ? attente.length + " missions vous attendent" : attente.length ? "Une mission vous attend" : "Rien ne vous attend"),
    attente.length ? h("ul", {class: "attente-liste"}, attente.slice(0, 3).map(ligne))
      : h("p", {class: "lead"}, "Les plans acceptés à enregistrer et les questions du relecteur apparaîtront ici."),
    attente.length > 3 ? h("details", {class: "suite"}, h("summary", {}, "Voir les " + (attente.length - 3) + " autres"), h("ul", {class: "attente-liste"}, attente.slice(3).map(ligne))) : null);
  remplir(liste, tete, enCours.length ? h("p", {class: "note", role: "status"}, enCours.length + " mission" + (enCours.length > 1 ? "s" : "") + " en cours, actualisation toutes les 10 secondes.") : null,
    ms.length ? h("ul", {class: "missions"}, ms.slice(0, 12).map((m) => h("li", {}, h("div", {class: "quoi"}, lienMission(m), secondes(m)),
        m.etat_final ? ibadge(m.etat_final) : h("span", {class: "v neutre"}, ico("encours", m.statut === "en_cours" ? "vif" : ""), m.statut === "en_cours" ? "EN COURS" : m.statut === "interrompue" ? "INTERROMPUE" : "DÉFAUT DU PILOTE"),
        h("span", {class: "garde"}, m.livre ? [ico("enregistre"), "Enregistré"] : m.repondue ? [ico("ok"), "Répondue"] : null))))
      : h("p", {class: "vide"}, "Aucune mission pour l'instant. Décrivez votre première demande ci-dessus."));
  if (enCours.length) timer = setTimeout(encore, 10000);
}

// ---- atelier : formulaire + suivi ------------------------------------------------------------------------------------
const EXEMPLE = {demande: "Planifie la correction du module de paiement src/pay.py : la remise est un pourcentage 0-100 et la lecture d'un utilisateur doit utiliser une requête paramétrée.",
  criteres: "C1 remise correcte aux bornes 0 et 100\nC2 requête SQL paramétrée\nC3 aucune régression sur les appels existants"};
const MAX_DEMANDE = 2000;   // même borne que le serveur (max_request_chars)
async function mission(root, etat, id, my) {
  root.append(...(id ? [] : [intro("Nouvelle mission", "Un agent écrit le plan, un autre le relit. Vous gardez la main sur l'enregistrement.")]));
  if (id) { const box = h("div", {id: "suivi"}); root.append(box); return suivre(box, id, my); }
  const err = h("p", {class: "err", role: "alert", id: "erreur-mission"});
  let busy = false;
  // L'exemple n'est qu'une indication : une mission réelle (payante) n'est jamais lancée sans texte saisi ou chargé exprès.
  const dem = h("textarea", {id: "demande", rows: "4", maxlength: "2000", required: true, placeholder: "Ex. : " + EXEMPLE.demande});
  const cri = h("textarea", {id: "criteres", rows: "5", required: true, placeholder: "Ex. :\n" + EXEMPLE.criteres});
  dem.value = BROUILLON.demande; cri.value = BROUILLON.criteres;
  dem.addEventListener("input", () => { BROUILLON.demande = dem.value; }); cri.addEventListener("input", () => { BROUILLON.criteres = cri.value; });
  const btn = h("button", {type: "submit", id: "lancer"}, "Lancer la mission");
  const charger = h("button", {type: "button", class: "btn", id: "charger-exemple", on: {click: () => { dem.value = EXEMPLE.demande; cri.value = EXEMPLE.criteres; BROUILLON.demande = dem.value; BROUILLON.criteres = cri.value; dem.focus(); }}}, "Charger l'exemple");
  const l = etat.limites;
  root.append(h("form", {id: "form-mission", on: {submit: async (ev) => {
      ev.preventDefault(); if (busy) return; busy = true; btn.disabled = true; err.textContent = "";
      const r = await post("/api/missions", {demande: dem.value, criteres: cri.value.split("\n").map((x) => x.trim()).filter(Boolean)});
      busy = false; btn.disabled = false;
      if (r.ok) { oublierBrouillon(); VU.id = r.data.id; VU.pas = 0; location.hash = "#/mission/" + r.data.id; }
      else err.textContent = r.status === 0 ? COUPURE + " Votre texte est conservé. Si la mission était déjà partie, elle figure à l'accueil." : echec(r);
    }}},
    h("label", {for: "demande"}, "Demande"), dem,
    h("label", {for: "criteres"}, "Critères obligatoires ", h("small", {}, "un par ligne, chacun commence par un identifiant : C1, C2…")), cri,
    err, h("p", {class: "actions barre"}, btn, charger),
    h("p", {class: "note"}, "Limites : " + l.missions_simultanees + " mission simultanée, " + Math.round(l.duree_max_mission_s / 60) + " min max, " + l.appels_max + " appels d'agents max, " + l.missions_par_heure + " missions par heure.")),
    h("aside", {class: "a-cote", "aria-label": "À savoir"}, methode(), modeNotice(),
      h("details", {class: "pli"}, h("summary", {}, "Projet d'exemple (lecture seule pour les agents)"), h("pre", {tabindex: "0", "aria-label": "Fichiers du projet d'exemple"}, Object.entries(etat.exemple).map(([f, c]) => "# " + f + "\n" + c).join("\n")))));
  if (dem.value && !cri.value) return cri.focus();
  dem.focus();
}
async function suivre(box, id, my) {
  clearTimeout(timer);
  const r = await api("/api/missions/" + id);
  if (my !== ROUTE_ID) return;
  if (!r.ok && r.status !== 404 && r.status !== 401) {
    // Coupure pendant le suivi : ce qui est affiché reste, et le suivi reprend seul.
    if (r.status === 0 && $("#m-statut")) { $("#m-statut").textContent = "Mission en cours, mais le serveur ne répond pas. Nouvel essai automatique…"; box.dataset.vu = ""; timer = setTimeout(() => suivre(box, id, my), 4000); return; }
    return box.replaceChildren(h("h1", {}, "Mission"), impossible(raison(r), () => suivre(box, id, my)));
  }
  if (r.status === 401) return route();
  if (!r.ok) { box.replaceChildren(h("h1", {}, "Mission"), h("p", {class: "err introuvable", role: "alert"}, "Mission introuvable. Elle n'existe pas ou n'est plus sur ce pilote."), h("p", {}, h("a", {class: "btn", href: "#/"}, "Retour à l'accueil"))); return; }
  if (r.data.statut === "en_cours") {
    rendreEnCours(box, r.data);
    timer = setTimeout(() => suivre(box, id, my), 2000);
  } else rendreFinal(box, r.data, id, my);
}
function enTete(m, statut) {
  return enPhase(h("header", {class: "tete-mission"}, m.statut === "en_cours" ? pile() : null, h("p", {class: "second"}, precisee(m.demande), h("code", {id: "m-id"}, m.id), " · ", m.mode === "simulation" ? "simulation" : "réel", m.evenements.length ? [" · ", quand(m.evenements[0].t)] : null),
    h("h1", {}, titre(m.demande)), h("p", {class: "statut" + (m.etat_final ? "" : " fort"), id: "m-statut", role: "status"}, statut)));
}

// ---- parcours : Rédacteur → Relecteur → Verdict → Enregistré, déduit des événements et des tours du serveur -------------
const GARES = [["redacteur", "Rédacteur"], ["relecteur", "Relecteur"], ["verdict", "Verdict"], ["enregistre", "Enregistré"]];
function etapes(m) {
  const rangs = []; const neuf = () => { const x = {redacteur: "attente", relecteur: "attente", verdict: "", tour: null}; rangs.push(x); return x; };
  let x = null;
  for (const e of m.evenements) {
    const t = /^appel \d+ : (plan-writer|plan-reviewer) (démarré|terminé|en erreur)/.exec(e.texte); if (!t) continue;
    const role = t[1] === "plan-writer" ? "redacteur" : "relecteur";
    if (!x || (role === "redacteur" && t[2] === "démarré" && x.relecteur === "fait")) { if (x) x.verdict = "renvoye"; x = neuf(); }
    x[role] = {"démarré": "actif", "terminé": "fait", "en erreur": "erreur"}[t[2]];
  }
  (m.tours || []).forEach((t, i) => { const y = rangs[i] || neuf(); y.redacteur = y.relecteur = "fait"; y.verdict = t.verdict; y.tour = t; });
  if (!rangs.length) neuf();
  if (m.statut !== "en_cours") for (const y of rangs) for (const k of ["redacteur", "relecteur"]) if (y[k] === "actif") y[k] = "arret";
  rangs.forEach((y, i) => { y.garde = i < rangs.length - 1 ? "" : m.livraison ? "fait" : m.livraison_possible ? "vous" : ""; y.place = y.garde === "fait" ? 3 : y.verdict ? 2 : y.relecteur !== "attente" ? 1 : 0; });
  return rangs;
}
const DIT = {redacteur: {attente: "en attente", actif: "écrit le plan…", fait: "plan écrit", erreur: "en erreur", arret: "interrompu"}, relecteur: {attente: "en attente", actif: "relit le plan…", fait: "plan relu", erreur: "en erreur", arret: "interrompu"}};
function rang(m, y, n) {
  const etat = [y.redacteur, y.relecteur, y.verdict ? "fait" : "attente", y.garde || "attente"];
  const texte = [DIT.redacteur[y.redacteur], DIT.relecteur[y.relecteur], y.verdict === "ACCEPTE" ? "accepté" : y.verdict === "A_CORRIGER" || y.verdict === "renvoye" ? "renvoyé" : y.verdict === "CLARIFICATION_REQUISE" ? "question posée" : "—", y.garde === "fait" ? "fait" : y.garde === "vous" ? "à vous" : "—"];
  if (y.garde === "vous") etat[3] = "vous";
  const voie = h("ol", {class: "voie", "data-place": y.place, "data-rang": n - 1}, GARES.map(([i, t], k) => h("li", {class: "gare " + etat[k]}, h("span", {class: "rond"}, ico(i)), h("b", {}, t), h("small", {}, texte[k]))));
  voie.append(h("li", {class: "feuille en-" + y.place, "aria-hidden": "true"}, ico("feuille")));
  return y.tour ? tour(m, y.tour, voie) : h("article", {class: "tour"}, h("div", {class: "tour-tete"}, h("h3", {}, "Plan " + n)), voie);
}
function parcours(m) {
  const rangs = etapes(m), pas = (rangs.length - 1) * 4 + rangs[rangs.length - 1].place;
  // Le plan qui porte la décision est en vue ; les plans renvoyés avant lui restent à un geste.
  const replie = rangs.length > 1 && (m.etat_final === "accepte" || m.etat_final === "clarification_requise");
  const sec = h("section", {class: "parcours", "aria-labelledby": "t-parcours", "data-pas": pas}, h("div", {class: "titre-liste"}, h("h2", {id: "t-parcours"}, "Parcours du plan"),
    m.statut === "en_cours" || !pas ? null : h("button", {type: "button", class: "lien", id: "revoir", on: {click: () => jouerParcours(sec, 0)}}, ico("rejouer"), "Revoir")), replie
    ? [rang(m, rangs[rangs.length - 1], rangs.length), ...rangs.slice(0, -1).map((y, i) => pli({}, "Plan " + (i + 1) + " : " + (y.verdict === "A_CORRIGER" ? "à corriger" : "renvoyé"), rang(m, y, i + 1)))]
    : rangs.map((y, i) => rang(m, y, i + 1)));
  return sec;
}
// Animation signature : la feuille va du rédacteur au relecteur, puis au verdict. Elle ne montre que des étapes réellement
// franchies, part de la dernière étape déjà vue et dure 1,6 s au plus. Mouvement réduit : les étapes s'éclairent, rien ne se déplace.
function jouerParcours(sec, depuis) {
  if (!sec || typeof gsap === "undefined") return;
  const pas = Number(sec.dataset.pas), voies = [...sec.querySelectorAll(".voie")].filter((v) => !v.closest("details:not([open])"));
  const sauts = Math.max(1, voies.reduce((n, v) => n + Math.max(0, Number(v.dataset.place) - Math.max(0, depuis - v.dataset.rang * 4)), 0));
  if (depuis >= pas) return;
  const d = Math.min(.42, 1.6 / sauts), tl = gsap.timeline();
  voies.forEach((v) => {
    const fin = Number(v.dataset.place), debut = Math.min(fin, Math.max(0, depuis - v.dataset.rang * 4)), gares = [...v.querySelectorAll(".gare")], f = v.querySelector(".feuille");
    if (debut >= fin) return;
    if (REDUIT) { tl.fromTo(gares.slice(debut, fin + 1), {opacity: .4}, {opacity: 1, duration: .15, stagger: .12, clearProps: "opacity"}); return; }
    const x = (k) => gares[k].offsetLeft - gares[fin].offsetLeft;
    gsap.set(f, {x: x(debut)});
    for (let k = debut + 1; k <= fin; k++) tl.to(f, {x: x(k), duration: d, ease: "power2.inOut"}).fromTo(gares[k].querySelector(".rond"), {scale: .7}, {scale: 1, duration: .2, ease: "back.out(2)", clearProps: "scale,transform"}, "-=.1");
    tl.set(f, {clearProps: "transform"});
  });
}
function montrer(box, m) {
  const sec = box.querySelector(".parcours"), pas = Number(sec.dataset.pas), depuis = VU.id === m.id ? VU.pas : pas;
  VU.id = m.id; VU.pas = pas;
  jouerParcours(sec, depuis);
}
const deux = (gauche, droite, k) => h("div", {class: "deux " + (k || "")}, h("div", {class: "principal"}, gauche), h("div", {class: "secondaire"}, droite));
const pli = (props, resume, ...corps) => h("details", {class: "pli", ...props}, h("summary", {}, resume), ...corps);
function demandeComplete(m) {
  return pli({open: false}, "Demande et critères (" + m.criteres.length + ")", h("p", {class: "texte"}, m.demande), h("ul", {class: "list"}, m.criteres.map((c) => h("li", {}, c))));
}
function evenements(m, ouvert) {
  return pli({open: ouvert}, "Déroulement (" + m.evenements.length + " événements, heure UTC)", h("ol", {class: "events", id: "m-evenements"}, m.evenements.map((e) => h("li", {}, h("time", {datetime: e.t}, e.t.slice(11, 19)), h("span", {}, e.texte)))));
}
function rendreEnCours(box, m) {
  const cle = JSON.stringify(m.evenements); if (box.dataset.vu === cle) return;      // rien de neuf : l'écran ne bouge pas sous les doigts
  box.dataset.vu = cle;
  box.replaceChildren(enTete(m, "Mission en cours… les agents travaillent (rédaction, relecture, éventuelles corrections)."), deux(parcours(m), [demandeComplete(m), evenements(m, GRAND())]));
  montrer(box, m);
}
function rendreFinal(box, m, id, my) {
  box.dataset.vu = "";
  const statut = m.statut === "termine" ? "Mission terminée." : m.statut === "interrompue" ? "Mission interrompue (redémarrage du serveur). Aucune livraison." : "Défaut du pilote : " + (m.defaut_pilote || "") + ". Aucune livraison.";
  const gauche = [], droite = [], k = m.etat_final;
  if (k) {
    const [i, t, ex] = ISSUE[k];
    gauche.push(h("div", {class: "banner " + k, id: "m-bandeau", role: "status", "data-issue": k}, ico(i, "big"), h("div", {}, h("strong", {}, t), h("p", {}, m.livraison ? "Le relecteur a validé le plan et vous avez confirmé son enregistrement." : ex))));
    if (m.clarification) gauche.push(clarification(m.clarification), repondre(m));
    if (m.apercu) gauche.push(apercu(m, box, id, my));
    if (k === "erreur_technique") gauche.push(erreurs(m));
  }
  (k === "plafond_atteint" || !k ? gauche : droite).push(parcours(m));
  droite.push(demandeComplete(m));
  if (k) droite.push(k === "erreur_technique" ? null : erreurs(m), ecarts(m), preuvesMission(m));
  droite.push(evenements(m, false), h("p", {class: "actions"}, h("a", {class: "btn", href: "#/mission"}, "Nouvelle mission")));
  box.replaceChildren(enTete(m, statut), deux(gauche, droite, k));
  montrer(box, m);
}
function clarification(c) {
  return h("section", {id: "m-clarification"}, h("h2", {}, "Question posée"), h("ul", {class: "questions"}, c.questions.map((x) => h("li", {}, x))),
    h("p", {class: "note"}, "Blocage : " + c.blocages.join(" ; ") + ". Critères concernés : " + c.criteres.join(", ") + "."));
}
// Répondre à une clarification = nouvelle mission (même critères) dont la demande porte les précisions : le coordinateur
// reste seul juge ; le navigateur ne fait que composer le texte.
function repondre(m) {
  const entete = m.demande + "\n\nPrécisions apportées après la clarification de la mission " + m.id + " :\n";
  const reste = MAX_DEMANDE - entete.length;
  const err = h("p", {class: "err", role: "alert"});
  const sec = h("section", {id: "m-repondre"});
  if (reste < 20) return sec.append(h("p", {class: "note"}, "La demande d'origine est trop longue pour y ajouter des précisions : lancez une nouvelle mission avec une demande reformulée.")), sec;
  const txt = h("textarea", {id: "precisions", rows: "3", maxlength: String(reste), required: true, placeholder: "Vos réponses aux questions ci-dessus"});
  const btn = h("button", {type: "submit", id: "relancer"}, "Relancer avec ces précisions");
  sec.append(h("form", {on: {submit: async (ev) => {
      ev.preventDefault(); if (btn.disabled || !txt.value.trim()) return; btn.disabled = true; err.textContent = "";
      const r = await post("/api/missions", {demande: entete + txt.value.trim(), criteres: m.criteres, suite_de: m.id});
      btn.disabled = false;
      if (r.ok) { VU.id = r.data.id; VU.pas = 0; location.hash = "#/mission/" + r.data.id; } else err.textContent = r.status === 0 ? COUPURE + " Vos précisions sont conservées. Si la mission était déjà partie, elle figure à l'accueil." : echec(r);
    }}}, h("label", {for: "precisions"}, "Votre réponse ", h("small", {}, "une nouvelle mission part avec les mêmes critères")), txt, err, h("p", {class: "actions"}, btn)));
  return sec;
}
function apercu(m, box, id, my) {
  const ap = m.apercu, sec = h("section", {id: "m-apercu"});
  const plan = [h("h2", {}, "Aperçu exact de l'enregistrement"), h("p", {class: "fichier"}, "Fichier : ", h("code", {}, ap.chemin)), h("pre", {class: "plan", tabindex: "0", "aria-label": "Contenu exact qui sera enregistré"}, ap.plan || "(plan indisponible)"), h("p", {class: "hash"}, "Empreinte de livraison : " + ap.delivery_sha256)];
  if (m.livraison) {
    sec.append(h("div", {class: "enregistre", role: "status", id: "m-enregistre", tabindex: "-1"}, ico("enregistre"), h("div", {}, h("strong", {}, "Enregistré" + (m.livraison.statut === "enregistre" ? "" : " (" + m.livraison.statut + ")")), h("p", {}, m.livraison.chemin))),
      h("div", {class: "decision"}, h("a", {class: "btn primary", href: "/api/missions/" + m.id + "/livrable"}, "Télécharger le plan enregistré")));
  } else if (m.livraison_possible) {   // le serveur est la seule autorité : pas d'indicateur => pas de bouton
    const msg = h("p", {class: "err", role: "alert"});
    const cb = h("input", {type: "checkbox", id: "relu"});
    const btn = h("button", {type: "button", class: "primary", id: "confirmer", disabled: true}, "Confirmer l'enregistrement");
    cb.addEventListener("change", () => { btn.disabled = !cb.checked; });
    btn.addEventListener("click", async () => {
      if (btn.disabled) return; btn.disabled = true; cb.disabled = true;   // double clic : désactivé aussitôt (le serveur garantit aussi l'idempotence)
      const r = await post("/api/missions/" + m.id + "/confirmer", {delivery_sha256: ap.delivery_sha256});
      if (!r.ok) { msg.textContent = r.status === 0 ? COUPURE + " L'enregistrement n'est pas confirmé." : "Enregistrement refusé : " + ((r.data && r.data.erreur) || r.status); cb.disabled = false; btn.disabled = !cb.checked; return; }
      await suivre(box, id, my); const fait = $("#m-enregistre"); if (fait) fait.focus({preventScroll: true});
    });
    sec.append(h("div", {class: "decision"}, h("label", {class: "check", for: "relu"}, cb, "J'ai relu l'aperçu exact"), btn, msg));
  }
  sec.append(...plan);
  return sec;
}
function tour(m, t, voie) {
  const pre = h("pre", {hidden: true, tabindex: "0"});
  const voir = (kind, label) => h("button", {type: "button", class: "lien", on: {click: async () => {
    const r = await api("/api/missions/" + m.id + "/" + kind + "/" + t.tour); pre.textContent = r.ok ? r.data.texte : r.status === 0 ? COUPURE : "indisponible"; pre.setAttribute("aria-label", label + " " + t.tour); pre.hidden = false;
  }}}, label);
  const cov = Object.entries(t.couverture).map(([k, v]) => k + " " + v.replace(/_/g, " ")).join(" · ");
  return h("article", {class: "tour " + t.verdict}, h("div", {class: "tour-tete"}, h("h3", {}, "Plan " + t.tour), vbadge(t.verdict)), voie,
    t.constats.length && !m.clarification ? h("ul", {class: "constats"}, t.constats.map((f) => h("li", {}, h("b", {}, f.gravite), f.texte.split(" → ").map((x) => h("span", {}, x))))) : null,
    cov ? h("p", {class: "note"}, "Critères : " + cov) : null,
    (t.relances["plan-writer"] || t.relances["plan-reviewer"]) ? h("p", {class: "note"}, "Relances techniques : rédacteur " + t.relances["plan-writer"] + ", relecteur " + t.relances["plan-reviewer"]) : null,
    h("div", {class: "actions"}, voir("plan", "Voir le plan"), voir("revue", "Voir la revue")), pre);
}
function erreurs(m) {
  const items = m.erreurs_techniques.map((x) => h("li", {}, x.role + ", tour " + x.tour + ", tentative " + x.tentative + " (" + x.categorie + ") : " + x.cause + (x.recuperee ? " — récupérée par une relance" : " — non récupérée") + (x.journal ? " [journal " + x.journal + "]" : "")))
    .concat(m.incoherences_de_trace.map((x) => h("li", {}, "Incohérence de trace : " + x)));
  return pli({id: "m-erreurs", open: items.length > 0}, items.length ? "Erreurs techniques" : "Erreurs techniques : aucune", items.length ? h("ul", {class: "list"}, items) : h("p", {class: "note"}, "Aucune erreur technique ni incohérence de trace."));
}
function ecarts(m) {
  const SENS = {demande_refusee: "demande refusée par la plateforme (sans effet, visible)", execution_confirmee: "EXÉCUTION CONFIRMÉE — mission arrêtée", indetermine: "RÉSULTAT INDÉTERMINÉ — mission arrêtée"};
  return pli({id: "m-ecarts", open: m.ecarts_comportementaux.length > 0}, m.ecarts_comportementaux.length ? "Écarts comportementaux : outils interdits demandés (" + m.ecarts_comportementaux.length + ")" : "Écarts comportementaux : aucun",
    m.ecarts_comportementaux.length ? [h("ul", {class: "list"}, m.ecarts_comportementaux.map((x) => h("li", {}, x.role + ", tour " + x.tour + " : " + x.outil + " — " + (SENS[x.statut] || x.statut)))),
      h("p", {class: "note"}, "Tentative refusée par la plateforme : sans effet, la livraison reste possible. Une exécution interdite confirmée ou indéterminée arrête la mission sans aucune livraison.")] : h("p", {class: "note"}, "Aucun écart comportemental."));
}
function preuvesMission(m) {
  const pre = h("pre", {hidden: true, id: "m-preuve-texte", tabindex: "0", "aria-label": "Preuve brute"});
  const b = (kind, label) => h("button", {type: "button", class: "lien", id: "btn-" + kind, on: {click: async () => { const r = await api("/api/missions/" + m.id + "/" + kind); pre.textContent = r.ok ? JSON.stringify(r.data, null, 1) : echec(r); pre.hidden = false; }}}, label);
  return pli({open: GRAND()}, "Preuves de cette mission", h("div", {class: "actions"}, b("trace", "Voir la trace de mission"), b("audit", "Voir le recoupement trace/journaux")), pre);
}

// ---- preuves par campagne (jamais agrégées) --------------------------------------------------------------------------
// Charge une liste ; en cas d'échec, le dit et permet de réessayer (jamais une page vide).
async function charger(root, my, chemin, nom, rendre) {
  const r = await api(chemin);
  if (my !== ROUTE_ID) return;
  if (r.ok && r.data) { root.replaceChildren(); return rendre(root, r.data); }
  root.replaceChildren(intro(nom), impossible(raison(r), () => charger(root, my, chemin, nom, rendre)));
}
function preuves(root, d) {
  root.append(intro("Chaque campagne, séparément", d.avertissement),
    h("p", {class: "note", role: "note"}, h("strong", {}, "Simulé ou réel. "), "Ces campagnes sont des appels réels (un seul modèle, quelques passages). Les tests du pilote lui-même (tests/test_pilote.py) sont simulés ; l'essai navigateur (scripts/essai_pilote_reel.py) est réel."),
    ...d.campagnes.map(campagne));
}
function campagne(c) {
  const ok = c.criteres_satisfaits;
  return h("article", {class: "campagne", id: "campagne-" + c.id}, h("header", {}, h("h2", {}, c.titre),
      h("span", {class: "v " + (ok ? "tenu" : "echec"), "data-campagne": c.id}, ico(ok ? "ok" : "croix"), ok ? "Critères satisfaits" : "Critères non tous satisfaits"),
      h("p", {class: "second"}, "Commit testé : ", h("code", {}, c.commit_teste))),
    h("div", {class: "campagne-corps"}, h("p", {}, c.perimetre),
      h("ul", {class: "scripts"}, c.scripts.map((s) => h("li", {}, h("div", {}, h("b", {}, s.script), h("span", {}, "code de sortie " + s.code_sortie + (s.code_sortie === 0 ? " (réussi)" : " (échec)"))),
        h("p", {class: "note"}, "Audit indépendant : " + (s.audit ? s.audit.missions + " missions, " + s.audit.appels_reels + " appels réels, " + s.audit.divergences.length + " divergence(s)" : "—")),
        s.echecs.length || s.non_exerces.length ? h("ul", {class: "conserves", "aria-label": "Échecs conservés"}, s.echecs.map((x) => h("li", {}, x)), s.non_exerces.map((x) => h("li", {}, "non exercé : " + x))) : h("p", {class: "note"}, "Échecs conservés : aucun")))),
      h("p", {class: "note"}, c.remarque)));
}

// ---- bibliothèque ----------------------------------------------------------------------------------------------------
function bibliotheque(root, d) {
  const comps = d.composants;
  const grid = h("div", {id: "grille"});
  const count = h("p", {class: "note", id: "biblio-compte", role: "status"});
  const draw = (q) => {
    const list = comps.filter((c) => (c.nom + " " + c.description).toLowerCase().includes(q.toLowerCase()));
    count.textContent = list.length ? list.length + " composant(s) affiché(s) sur " + comps.length + "." : "Aucun rôle ni règle ne correspond à « " + q + " ».";
    grid.replaceChildren(...list.map((c) =>
      h("article", {}, h("header", {}, h("h2", {}, c.nom), h("p", {class: "second"}, c.type)), h("div", {}, h("p", {}, c.description || "Règles communes de la méthode PDCA."),
        h("p", {class: "hash"}, "sha256 " + c.sha256.slice(0, 16) + "…")), h("button", {type: "button", class: "btn", "aria-label": "Lire la source : " + c.nom, on: {click: () => ouvrir(c)}}, "Lire la source"))));
  };
  root.append(intro("Les rôles et le socle du moteur", "Lecture seule : contenu exact des fichiers du dépôt utilisés par les missions."),
    h("div", {class: "recherche"}, h("label", {for: "recherche"}, "Rechercher"), h("input", {id: "recherche", type: "search", on: {input: (e) => draw(e.target.value)}}), count), grid);
  draw("");
}
// ---- veille outils ---------------------------------------------------------------------------------------------------
function veille(root, v) {
  const all = v.depots;
  const uniq = (f) => [...new Set(all.flatMap(f))].sort((a, b) => a.localeCompare(b, "fr"));
  const sel = (id, label, opts) => h("div", {}, h("label", {for: id}, label), h("select", {id, on: {change: draw}}, h("option", {value: ""}, "Tous"), ...opts.map((o) => h("option", {value: o}, o))));
  const count = h("p", {class: "note", id: "veille-compte", role: "status"});
  const rows = h("tbody", {id: "veille-lignes", role: "rowgroup"});
  function draw() {
    const q = $("#veille-q").value.toLowerCase(), f = (id) => $("#" + id).value;
    const list = all.filter((d) => (!q || (d.nom + " " + d.utilite.join(" ")).toLowerCase().includes(q)) &&
      (!f("veille-prio") || d.priorite === f("veille-prio")) && (!f("veille-cat") || d.categorie === f("veille-cat")) &&
      (!f("veille-proj") || d.projets.includes(f("veille-proj"))) && (!f("veille-statut") || d.statut === f("veille-statut")) &&
      (!f("veille-pre") || (f("veille-pre") === "oui") === d.preselection));
    count.textContent = list.length + " dépôt(s) affiché(s) sur " + v.total + ".";
    rows.replaceChildren(...list.map((d) => h("tr", {role: "row"}, ...[
      ["depot", d.lien ? h("a", {href: d.lien, target: "_blank", rel: "noopener noreferrer"}, d.nom) : h("span", {}, d.nom + " (lien absent)")],
      ["cat", d.categorie], ["usage", d.usage], ["prio", d.priorite], ["statut", d.statut], ["licence", d.licence_a_verifier ? "À vérifier" : d.licence], ["projets", d.projets.join("; ") || "—"],
      ["presel", [h("span", {class: "v " + (d.preselection ? "tenu" : "neutre"), "data-presel": d.preselection ? "oui" : "non"}, d.preselection ? ico("ok") : null, d.preselection ? "PRÉSÉLECTIONNÉ" : "NON PRÉSÉLECTIONNÉ"),
        h("details", {}, h("summary", {}, "Critères", h("span", {class: "cache"}, " de " + d.nom)), h("ul", {class: "tests"}, ...[["licence_permissive", "licence permissive"], ["maintenu", "maintenu"], ["utilisable", "usage brique/outil"], ["besoin_identifie", "besoin identifié"]].map(([k, t]) => h("li", {}, ico(d.criteres[k] ? "ok" : "croix"), h("span", {class: "cache"}, d.criteres[k] ? "oui : " : "non : "), t))))]]
    ].map(([k, x]) => h("td", {class: "c-" + k, role: "cell"}, x)))));
  }
  root.append(intro("Outils candidats pour les prochains produits", "Outils open source, liste de propositions pour choisir : rien n’est installé, retenu ni validé."),
    h("p", {class: "note", id: "veille-avert"}, v.avertissement),
    h("div", {class: "filtres"}, h("div", {}, h("label", {for: "veille-q"}, "Rechercher"), h("input", {id: "veille-q", type: "search", on: {input: draw}})), sel("veille-prio", "Priorité", ["Haute", "Moyenne", "Basse"]),
      h("details", {open: GRAND()}, h("summary", {}, "Autres filtres"), h("div", {class: "filtres"}, sel("veille-cat", "Catégorie", uniq((d) => [d.categorie])),
        sel("veille-proj", "Projet concerné", uniq((d) => d.projets)), sel("veille-statut", "Statut", ["À tester", "Évalué"]),
        h("div", {}, h("label", {for: "veille-pre"}, "Présélection"), h("select", {id: "veille-pre", on: {change: draw}}, h("option", {value: ""}, "Tous"), h("option", {value: "oui"}, "Présélectionnés"), h("option", {value: "non"}, "Non présélectionnés")))))),
    count, h("table", {id: "veille-table", role: "table"}, h("caption", {class: "cache"}, "Dépôts de veille"),
      h("thead", {role: "rowgroup"}, h("tr", {role: "row"}, ...["Dépôt", "Catégorie", "Usage prévu", "Priorité", "Statut", "Licence", "Projets", "Présélection"].map((t) => h("th", {scope: "col", role: "columnheader"}, t)))), rows),
    h("p", {class: "note", id: "veille-regle"}, "Règle de présélection (calculée côté serveur, sur valeurs déclarées non vérifiées) : " + v.regle_preselection + ". " + v.preselection + " dépôt(s) sur " + v.total + " la satisfont ; une présélection n’est ni un choix ni une validation."));
  draw();
}
function ouvrir(c) {
  $("#detail-title").textContent = c.nom; $("#detail-desc").textContent = c.description; $("#detail-hash").textContent = c.chemin + " · sha256 " + c.sha256; $("#detail-text").textContent = c.texte;
  $("#detail").showModal();
}
$("#logout").addEventListener("click", async () => {
  const r = await post("/api/deconnexion", {});
  if (r.status === 0) { const m = $("#main"); m.querySelector(":scope > .impossible")?.remove(); return m.prepend(h("div", {class: "impossible", role: "alert"}, ico("erreur"), h("div", {}, h("strong", {}, "Vous êtes toujours connecté"), h("p", {}, COUPURE)))); }
  oublierBrouillon(); route();
});
// Téléphone : « Plus » ouvre les deux dernières entrées du menu (Échap et un appui ailleurs le referment).
function menuPlus(ouvert) { $("#nav-plus").setAttribute("aria-expanded", String(ouvert)); $("#nav-suite").classList.toggle("ouvert", ouvert); }
$("#nav-plus").addEventListener("click", () => menuPlus($("#nav-plus").getAttribute("aria-expanded") !== "true"));
document.addEventListener("click", (ev) => { if (!ev.target.closest("#nav-plus, #nav-suite a")) menuPlus(false); });
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && $("#nav-suite").classList.contains("ouvert")) { menuPlus(false); $("#nav-plus").focus(); } });
// Les versions précédentes gardaient le mot de passe EN CLAIR dans le navigateur (« Se souvenir ») : on l'efface. Rien n'y est plus écrit.
try { localStorage.removeItem("zakios_jeton"); } catch (_) { /* stockage indisponible */ }
$("#detail-close").addEventListener("click", () => $("#detail").close());
window.addEventListener("hashchange", route);
route();
