"use strict";
// Le navigateur n'applique AUCUNE règle de coordination : verdicts, issue, livraison possible, aperçu et enregistrement
// viennent exclusivement du serveur. Tout texte venant du serveur est inséré avec textContent (jamais de balisage injecté).
const $ = (s) => document.querySelector(s);
const HDR = {"X-Zakios-Pilote": "1", "Content-Type": "application/json"};
const REDUIT = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
let timer = null, MODE = "reel", ROUTE_ID = 0, OUBLI = false;

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === false || v == null) continue;
    if (k === "class") e.className = v; else if (k === "on") for (const [ev, fn] of Object.entries(v)) e.addEventListener(ev, fn); else e.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}
async function api(path, opts) {
  const r = await fetch(path, Object.assign({headers: HDR, credentials: "same-origin"}, opts || {}));
  let data = null; try { data = await r.json(); } catch (_) { /* non JSON */ }
  return {ok: r.ok, status: r.status, data};
}
const post = (p, body) => api(p, {method: "POST", body: JSON.stringify(body)});
function anim(root) {
  if (REDUIT || typeof gsap === "undefined") return;
  const cibles = root.querySelectorAll(".reveal");
  if (!cibles.length) return;
  gsap.from(cibles, {y: 10, opacity: 0, duration: .35, stagger: .05, ease: "power1.out", clearProps: "all"});
}

// ---- verdicts : icône + texte + couleur (jamais la couleur seule) ----------------------------------------------------
const VERDICT = {ACCEPTE: ["✔", "ACCEPTÉ"], A_CORRIGER: ["↻", "À CORRIGER"], CLARIFICATION_REQUISE: ["?", "CLARIFICATION REQUISE"]};
const ISSUE = {
  accepte: ["✔", "ACCEPTÉ", "Le relecteur a validé le plan. Rien n'est enregistré avant votre confirmation explicite."],
  clarification_requise: ["?", "CLARIFICATION REQUISE", "Une décision de votre part est nécessaire. Aucune livraison n'est proposée."],
  plafond_atteint: ["■", "PLAFOND ATTEINT", "Trois plans ont été refusés (À CORRIGER). Aucune livraison n'est proposée."],
  erreur_technique: ["⚠", "ERREUR TECHNIQUE", "La mission s'est arrêtée sur un dysfonctionnement. Aucune livraison n'est proposée."]};
const vbadge = (v) => { const [i, t] = VERDICT[v] || ["–", "SANS REVUE"]; return h("span", {class: "v " + (v || "neutre"), "data-verdict": v || "aucun"}, h("i", {"aria-hidden": "true"}, i), t); };
const ibadge = (k) => { const [i, t] = ISSUE[k]; return h("span", {class: "v " + k, "data-issue": k}, h("i", {"aria-hidden": "true"}, i), t); };

// ---- routage ---------------------------------------------------------------------------------------------------------
const CRUMB = {dashboard: "Vue d’ensemble", mission: "Atelier de mission", preuves: "Preuves par campagne", bibliotheque: "Bibliothèque", veille: "Veille outils", compte: "Mot de passe", reinitialiser: "Mot de passe oublié"};
function parse() {
  const p = location.hash.replace(/^#\/?/, "").split("/");
  return {page: ["mission", "preuves", "bibliotheque", "veille", "compte", "reinitialiser"].includes(p[0]) ? p[0] : "dashboard", id: p[1] || ""};
}
async function route() {
  clearTimeout(timer); const my = ++ROUTE_ID;
  const {page, id} = parse();
  const main = $("#main");
  document.querySelectorAll("#nav a").forEach((a) => { const on = a.dataset.nav === page; a.classList.toggle("active", on); on ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current"); });
  $("#crumb").textContent = CRUMB[page];
  document.title = CRUMB[page] + " — ZakiOS";
  const s = await api("/api/sante");          // sonde non authentifiée : évite une erreur 401 dans la console avant connexion
  if (my !== ROUTE_ID) return;
  modeBadge(s.data || {});
  $("#logout").hidden = !(s.data && s.data.connecte);
  $("#lien-compte").hidden = !(s.data && s.data.connecte && s.data.login_mode === "credentials");
  OUBLI = !!(s.data && s.data.oubli);
  if (page === "reinitialiser" && OUBLI) return reinitialiser(main, id);
  if (!(s.data && s.data.connecte)) return connexion(main, s.data && s.data.login_mode);
  const e = await api("/api/etat");
  if (!e.ok) return connexion(main);
  MODE = e.data.mode; modeBadge(e.data);
  main.replaceChildren();
  const root = h("div", {});
  main.append(root);
  if (page === "dashboard") await dashboard(root, e.data);
  else if (page === "mission") await mission(root, e.data, id, my);
  else if (page === "preuves") await preuves(root);
  else if (page === "veille") await veille(root);
  else if (page === "compte") compte(root, s.data.login_mode);
  else if (page === "bibliotheque") await bibliotheque(root);
  else location.hash = "#/";
  if (my !== ROUTE_ID) return;
  anim(root);
  main.focus({preventScroll: true});
}
function modeBadge(d) {
  const m = $("#mode");
  if (!d.mode) { m.className = "mode"; m.textContent = ""; m.hidden = true; return; }   // non connecté : le serveur ne révèle pas le mode
  m.hidden = false; m.className = "mode " + d.mode;
  m.textContent = d.mode === "simulation" ? "SIMULATION — aucun modèle n'est appelé" : "Mode réel — appels à de vrais agents";
}
const intro = (eyebrow, title, lead) => [h("span", {class: "eyebrow reveal"}, eyebrow), h("h1", {class: "reveal"}, title), h("p", {class: "lead reveal"}, lead)];
function modeNotice() {
  return MODE === "simulation"
    ? h("div", {class: "notice sim reveal", role: "note"}, h("span", {"aria-hidden": "true"}, "◉"), h("div", {}, h("strong", {}, "Mode simulation. "), "Les rôles sont simulés : aucun modèle n'est appelé et les résultats ne prouvent rien sur les vrais agents."))
    : h("div", {class: "notice reveal", role: "note"}, h("span", {"aria-hidden": "true"}, "◉"), h("div", {}, h("strong", {}, "Appels réels. "), "Les agents sont de vrais appels à Claude (outils Read, Glob, Grep). Rien n'est écrit dans un projet réel : chaque mission s'exécute dans une copie jetable."));
}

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
  const fields = credMode
    ? [h("label", {for: "identifiant"}, "Identifiant"), inpUser, h("label", {for: "jeton"}, "Mot de passe"), inp]
    : [h("label", {for: "jeton"}, "Jeton d'accès"), inp];
  main.replaceChildren(h("div", {class: "panel"}, h("h1", {}, "Accès au pilote"), info ? h("p", {class: "notice", role: "status", id: "info-connexion"}, info) : null,
    h("p", {class: "lead"}, credMode ? "Ce pilote est privé : saisissez vos identifiants." : "Ce pilote est privé : saisissez le jeton d'accès."),
    h("form", {id: "form-connexion", on: {submit: async (ev) => {
      ev.preventDefault();
      const jeton = inp.value; inp.value = ""; voir.masquer(); err.textContent = "";
      const identifiant = credMode ? inpUser.value.trim() : undefined;
      const body = Object.assign(credMode ? {identifiant, jeton} : {jeton}, {souvenir: cbSouvenir.checked});
      const r = await post("/api/connexion", body);   // « se souvenir » = cookie de session longue (HttpOnly), jamais le mot de passe
      if (r.ok) route();
      else { err.textContent = (r.data && r.data.erreur) || "échec de connexion"; }
    }}}, ...fields, voir.ligne,
    h("label", {class: "check u-souvenir", for: "souvenir"}, cbSouvenir, "Se souvenir sur cet appareil (30 jours)"),
    h("p", {class: "u-mt12"}, h("button", {type: "submit"}, "Entrer")), err),
    credMode && OUBLI ? motDePasseOublie() : null));
  (inpUser || inp).focus();
}

function motDePasseOublie() {
  const info = h("p", {class: "note", role: "status", id: "info-oubli"});
  const btn = h("button", {type: "button", class: "btn secondary", id: "oubli", on: {click: async () => {
    btn.disabled = true;
    const r = await post("/api/mot-de-passe-oublie", {});
    btn.disabled = r.ok;
    info.textContent = r.ok ? "Un lien valable 30 minutes a été demandé pour l'adresse de l'administrateur. Pensez à regarder les indésirables."
      : (r.data && r.data.erreur) || "échec (" + r.status + ")";
  }}}, "Mot de passe oublié ?");
  return h("div", {class: "u-mt12"}, btn, info);
}
function reinitialiser(main, code) {
  history.replaceState(null, "", "#/reinitialiser");       // le code ne reste ni dans la barre d'adresse ni dans l'historique
  const err = h("p", {class: "err", role: "alert", id: "erreur-reinit"});
  const champ = (id) => h("input", {id, type: "password", autocomplete: "new-password", required: true, minlength: "12", maxlength: "200", ...SAISIE_EXACTE});
  const nouveau = champ("reinit-nouveau"), confirme = champ("reinit-confirme");
  const voir = afficherSecret("voir-reinit", "Afficher les mots de passe", [nouveau, confirme]);
  const btn = h("button", {type: "submit"}, "Enregistrer le mot de passe");
  main.replaceChildren(h("div", {class: "panel"}, h("h1", {}, "Choisir un nouveau mot de passe"),
    h("p", {class: "lead"}, "Toutes les sessions seront fermées, sur tous vos appareils."),
    h("form", {id: "form-reinit", on: {submit: async (ev) => {
      ev.preventDefault(); if (btn.disabled) return; err.textContent = "";
      if (nouveau.value !== confirme.value) { err.textContent = "Les deux mots de passe sont différents."; confirme.focus(); return; }
      btn.disabled = true; voir.masquer();
      const r = await post("/api/reinitialiser", {code, nouveau: nouveau.value});
      btn.disabled = false;
      if (!r.ok) { err.textContent = (r.data && r.data.erreur) || "échec (" + r.status + ")"; return; }
      motDePasseChange();
    }}},
    h("label", {for: "reinit-nouveau"}, "Nouveau mot de passe (12 caractères minimum)"), nouveau,
    h("label", {for: "reinit-confirme"}, "Confirmer le nouveau mot de passe"), confirme, voir.ligne,
    h("p", {class: "u-mt12"}, btn), err), h("p", {}, h("a", {href: "#/"}, "Retour à la connexion"))));
  nouveau.focus();
}
function motDePasseChange() {
  history.replaceState(null, "", "#/");
  $("#logout").hidden = $("#lien-compte").hidden = true; modeBadge({}); $("#crumb").textContent = CRUMB.dashboard;
  connexion($("#main"), "credentials", "Mot de passe changé. Reconnectez-vous avec le nouveau.");
}

// ---- mot de passe ----------------------------------------------------------------------------------------------------
function compte(root, loginMode) {
  root.append(...intro("Votre accès", "Changer le mot de passe.", "Toutes les sessions seront fermées, sur tous vos appareils. Vous vous reconnecterez avec le nouveau."));
  if (loginMode !== "credentials") { root.append(h("p", {class: "note"}, "Ce pilote utilise un jeton : il se change sur le serveur.")); return; }
  const err = h("p", {class: "err", role: "alert", id: "erreur-passe"});
  const champ = (id, auto, min) => h("input", {id, type: "password", autocomplete: auto, required: true, maxlength: "200", minlength: min, ...SAISIE_EXACTE});
  const actuel = champ("passe-actuel", "current-password"), nouveau = champ("passe-nouveau", "new-password", "12"), confirme = champ("passe-confirme", "new-password", "12");
  const voir = afficherSecret("voir-passe", "Afficher les mots de passe", [actuel, nouveau, confirme]);
  const btn = h("button", {type: "submit"}, "Changer le mot de passe");
  root.append(h("form", {id: "form-passe", class: "panel reveal", on: {submit: async (ev) => {
      ev.preventDefault(); if (btn.disabled) return; err.textContent = "";
      if (nouveau.value !== confirme.value) { err.textContent = "Les deux nouveaux mots de passe sont différents."; confirme.focus(); return; }
      btn.disabled = true; voir.masquer();
      const r = await post("/api/mot-de-passe", {actuel: actuel.value, nouveau: nouveau.value});
      btn.disabled = false;
      if (r.status === 401) return route();
      if (!r.ok) { err.textContent = (r.data && r.data.erreur) || "échec (" + r.status + ")"; return; }
      motDePasseChange();
    }}},
    h("label", {for: "passe-actuel"}, "Mot de passe actuel"), actuel,
    h("label", {for: "passe-nouveau"}, "Nouveau mot de passe (12 caractères minimum)"), nouveau,
    h("label", {for: "passe-confirme"}, "Confirmer le nouveau mot de passe"), confirme, voir.ligne,
    h("p", {class: "u-mt12"}, btn), err));
  actuel.focus();
}

// ---- vue d'ensemble --------------------------------------------------------------------------------------------------
function tempsRelatif(iso) {
  if (!iso) return "";
  const diff = Math.round((Date.now() - new Date(iso)) / 1000);
  if (diff < 60) return "il y a quelques secondes";
  if (diff < 3600) return "il y a " + Math.round(diff / 60) + " min";
  if (diff < 86400) return "il y a " + Math.round(diff / 3600) + " h";
  return "il y a " + Math.round(diff / 86400) + " j";
}
async function dashboard(root, etat) {
  const l = await api("/api/missions"); const ms = (l.data && l.data.missions) || [];
  const n = (k) => ms.filter((m) => m.etat_final === k).length;
  const enCours = ms.filter((m) => m.statut === "en_cours");
  const needsAction = ms.filter((m) => m.etat_final === "clarification_requise");
  root.append(...intro("Votre poste de pilotage", "Centre de commandement.", "Lancez une mission, suivez les agents, confirmez seulement après relecture."), modeNotice());

  if (enCours.length) {
    root.append(h("section", {class: "panel reveal u-bl-ok", "aria-label": "Missions actives"},
      h("div", {class: "row between"}, h("h2", {class: "u-m0"}, h("span", {class: "blink u-ok-dot", "aria-hidden": "true"}, "◉"), enCours.length + " mission" + (enCours.length > 1 ? "s" : "") + " en cours"), h("span", {class: "note"}, "Actualisation dans 10 s")),
      h("ul", {class: "mlist mlist-2l"}, enCours.map((m) => h("li", {}, h("div", {class: "row"}, h("a", {href: "#/mission/" + m.id}, m.id), h("span", {class: "v neutre"}, "EN COURS"), h("span", {class: "note u-mla"}, tempsRelatif(m.cree_le))), hokn(m.demande))))));
    timer = setTimeout(route, 10000);
  }

  root.append(
    h("h2", {class: "reveal"}, "Missions"),
    h("div", {class: "grid c4 reveal"}, stat(ms.length, "au total"), stat(enCours.length, "en cours"), stat(n("accepte"), "acceptées"), stat(n("clarification_requise"), "clarifications en attente")),
    h("p", {class: "note reveal"}, "Ces nombres décrivent uniquement les missions lancées sur ce pilote.")
  );

  if (needsAction.length) {
    root.append(h("section", {class: "panel reveal u-bl-info", "aria-label": "Actions requises"},
      h("h2", {class: "u-m006"}, "⚠ Décisions en attente (" + needsAction.length + ")"),
      h("p", {class: "note u-m0010"}, "Ces missions attendent votre décision pour progresser."),
      h("ul", {class: "mlist mlist-2l"}, needsAction.map((m) => h("li", {}, h("div", {class: "row"}, h("a", {href: "#/mission/" + m.id}, m.id), ibadge("clarification_requise"), h("span", {class: "note u-mla"}, tempsRelatif(m.cree_le))), hokn(m.demande))))));
  }

  root.append(h("section", {class: "panel reveal"},
    h("div", {class: "row between u-mb10"}, h("h2", {class: "u-m0"}, "Dernières missions"), h("a", {class: "btn", href: "#/mission"}, "Nouvelle mission ", h("span", {"aria-hidden": "true"}, "↗"))),
    ms.length ? h("ul", {class: "mlist mlist-2l"}, ms.slice(0, 12).map((m) => h("li", {},
        h("div", {class: "row"}, h("a", {href: "#/mission/" + m.id}, m.id),
          m.etat_final ? ibadge(m.etat_final) : h("span", {class: "v neutre"}, m.statut === "en_cours" ? "EN COURS" : m.statut),
          m.livre ? h("span", {class: "v accepte"}, h("i", {"aria-hidden": "true"}, "✔"), "enregistré") : null,
          h("span", {class: "note u-mla"}, tempsRelatif(m.cree_le))),
        hokn(m.demande))))
      : h("p", {class: "note"}, "Aucune mission pour l'instant.")));

  root.append(h("section", {class: "hero reveal", "aria-label": "Méthode PDCA"},
    h("div", {class: "hero-copy"}, h("h2", {}, "Du besoin au résultat, preuve après preuve."), h("p", {}, "Un plan est écrit, relu indépendamment, corrigé au plus deux fois, puis livré — ou arrêté s'il faut une décision de votre part.")),
    h("div", {class: "ring-wrap", "aria-hidden": "true"}, h("div", {class: "ring"}, h("b", {}, "Planifier"), h("b", {}, "Exécuter"), h("b", {}, "Vérifier"), h("b", {}, "Agir"), h("div", {class: "ring-core"}, "PDCA")))));
}
const hokn = (t) => t ? h("p", {class: "note u-m400"}, t) : null;
const stat = (v, t) => h("div", {class: "stat"}, h("strong", {}, String(v)), h("span", {}, t));

// ---- atelier : formulaire + suivi ------------------------------------------------------------------------------------
const EXEMPLE = {demande: "Planifie la correction du module de paiement src/pay.py : la remise est un pourcentage 0-100 et la lecture d'un utilisateur doit utiliser une requête paramétrée.",
  criteres: "C1 remise correcte aux bornes 0 et 100\nC2 requête SQL paramétrée\nC3 aucune régression sur les appels existants"};
const MAX_DEMANDE = 2000;   // même borne que le serveur (max_request_chars)
async function mission(root, etat, id, my) {
  root.append(...intro("Atelier de mission", "Confiez une mission aux agents.", "Chaque mission s'exécute dans une copie jetable d'un projet d'exemple ; vous gardez la main sur l'enregistrement."), modeNotice());
  if (id) { const box = h("div", {id: "suivi"}); root.append(box); return suivre(box, id, my); }
  const err = h("p", {class: "err", role: "alert", id: "erreur-mission"});
  let busy = false;
  // L'exemple n'est qu'une indication : une mission réelle (payante) n'est jamais lancée sans texte saisi ou chargé exprès.
  const dem = h("textarea", {id: "demande", rows: "4", maxlength: "2000", required: true, placeholder: "Ex. : " + EXEMPLE.demande});
  const cri = h("textarea", {id: "criteres", rows: "5", required: true, placeholder: "Ex. :\n" + EXEMPLE.criteres});
  const btn = h("button", {type: "submit", id: "lancer"}, "Lancer la mission");
  const charger = h("button", {type: "button", class: "btn secondary", id: "charger-exemple", on: {click: () => { dem.value = EXEMPLE.demande; cri.value = EXEMPLE.criteres; dem.focus(); }}}, "Charger l'exemple");
  const l = etat.limites;
  root.append(h("form", {id: "form-mission", class: "panel reveal", on: {submit: async (ev) => {
      ev.preventDefault(); if (busy) return; busy = true; btn.disabled = true; err.textContent = "";
      const r = await post("/api/missions", {demande: dem.value, criteres: cri.value.split("\n").map((x) => x.trim()).filter(Boolean)});
      busy = false; btn.disabled = false;
      if (r.ok) location.hash = "#/mission/" + r.data.id; else err.textContent = (r.data && r.data.erreur) || "échec (" + r.status + ")";
    }}},
    h("label", {for: "demande"}, "Demande"), dem,
    h("label", {for: "criteres"}, "Critères obligatoires (un par ligne, chacun commence par un identifiant : C1, C2…)"), cri,
    h("p", {class: "row"}, btn, charger), err,
    h("p", {class: "note"}, "Limites : " + l.missions_simultanees + " mission simultanée, " + Math.round(l.duree_max_mission_s / 60) + " min max, " + l.appels_max + " appels d'agents max, " + l.missions_par_heure + " missions par heure.")),
    h("details", {class: "panel reveal"}, h("summary", {}, "Projet d'exemple (lecture seule pour les agents)"), h("pre", {}, Object.entries(etat.exemple).map(([f, c]) => "# " + f + "\n" + c).join("\n"))));
  dem.focus();
}
async function suivre(box, id, my) {
  clearTimeout(timer);
  const r = await api("/api/missions/" + id);
  if (my !== ROUTE_ID) return;
  if (!r.ok) { box.replaceChildren(h("p", {class: "err", role: "alert"}, "Mission introuvable.")); return; }
  if (r.data.statut === "en_cours") {
    rendreEnCours(box, r.data);
    timer = setTimeout(() => suivre(box, id, my), 2000);
  } else rendreFinal(box, r.data, id, my);
}
function enTete(m) {
  return h("div", {class: "row between"}, h("h2", {}, "Mission ", h("code", {id: "m-id"}, m.id)), h("span", {class: "v " + (m.mode === "simulation" ? "neutre" : "accepte")}, m.mode === "simulation" ? "SIMULATION" : "RÉEL"));
}
function evenements(m, ouvert) {
  return h("details", {class: "panel", open: ouvert}, h("summary", {}, "Déroulement (" + m.evenements.length + " événements)"), h("ol", {class: "events", id: "m-evenements"}, m.evenements.map((e) => h("li", {}, e.t.slice(11, 19) + " — " + e.texte))));
}
function rendreEnCours(box, m) {
  box.replaceChildren(enTete(m), h("p", {class: "note", id: "m-statut", role: "status"}, "Mission en cours… les agents travaillent (rédaction, relecture, éventuelles corrections)."), evenements(m, true));
}
function rendreFinal(box, m, id, my) {
  const kids = [enTete(m)];
  kids.push(h("p", {class: "note", id: "m-statut", role: "status"}, m.statut === "termine" ? "Mission terminée." : m.statut === "interrompue" ? "Mission interrompue (redémarrage du serveur). Aucune livraison." : "Défaut du pilote : " + (m.defaut_pilote || "") + ". Aucune livraison."));
  if (m.etat_final) {
    const [i, t, ex] = ISSUE[m.etat_final];
    kids.push(h("div", {class: "banner " + m.etat_final, id: "m-bandeau", role: "status", "data-issue": m.etat_final}, h("span", {class: "big", "aria-hidden": "true"}, i), h("div", {}, h("strong", {}, t), h("p", {}, ex))));
    if (m.clarification) kids.push(clarification(m.clarification), repondre(m));
    if (m.apercu) kids.push(apercu(m, box, id, my));
    kids.push(h("h3", {}, "Plans et revues"), ...m.tours.map((t) => tour(m, t)));
    kids.push(erreurs(m), ecarts(m), preuvesMission(m));
  }
  kids.push(evenements(m, false), h("p", {}, h("a", {class: "btn", href: "#/mission"}, "Nouvelle mission")));
  box.replaceChildren(...kids);
  anim(box);
}
function clarification(c) {
  return h("section", {class: "card", id: "m-clarification"}, h("h3", {}, "Question posée"), h("p", {}, "Critères concernés : " + c.criteres.join(", ")),
    h("ul", {class: "list"}, c.blocages.map((x) => h("li", {}, "Blocage : " + x)), c.questions.map((x) => h("li", {}, "Question : " + x))));
}
// Répondre à une clarification = nouvelle mission (même critères) dont la demande porte les précisions : le coordinateur
// reste seul juge ; le navigateur ne fait que composer le texte.
function repondre(m) {
  const entete = m.demande + "\n\nPrécisions apportées après la clarification de la mission " + m.id + " :\n";
  const reste = MAX_DEMANDE - entete.length;
  const err = h("p", {class: "err", role: "alert"});
  const sec = h("section", {class: "card", id: "m-repondre"}, h("h3", {}, "Répondre et relancer"));
  if (reste < 20) return sec.append(h("p", {class: "note"}, "La demande d'origine est trop longue pour y ajouter des précisions : lancez une nouvelle mission avec une demande reformulée.")), sec;
  const txt = h("textarea", {id: "precisions", rows: "4", maxlength: String(reste), required: true, placeholder: "Vos réponses aux questions ci-dessus"});
  const btn = h("button", {type: "submit", id: "relancer"}, "Relancer avec ces précisions");
  sec.append(h("form", {on: {submit: async (ev) => {
      ev.preventDefault(); if (btn.disabled || !txt.value.trim()) return; btn.disabled = true; err.textContent = "";
      const r = await post("/api/missions", {demande: entete + txt.value.trim(), criteres: m.criteres});
      btn.disabled = false;
      if (r.ok) location.hash = "#/mission/" + r.data.id; else err.textContent = (r.data && r.data.erreur) || "échec (" + r.status + ")";
    }}}, h("label", {for: "precisions"}, "Vos précisions (une nouvelle mission est lancée avec les mêmes critères)"), txt, h("p", {}, btn), err));
  return sec;
}
function apercu(m, box, id, my) {
  const ap = m.apercu, sec = h("section", {class: "card", id: "m-apercu"});
  sec.append(h("h3", {}, "Aperçu exact de l'enregistrement"), h("p", {}, "Fichier : ", h("code", {}, ap.chemin)), h("p", {class: "hash"}, "Empreinte de livraison : " + ap.delivery_sha256), h("pre", {tabindex: "0", "aria-label": "Contenu exact qui sera enregistré"}, ap.plan || "(plan indisponible)"));
  if (m.livraison) {
    sec.append(h("div", {class: "banner accepte", role: "status", id: "m-enregistre"}, h("span", {class: "big", "aria-hidden": "true"}, "✔"), h("div", {}, h("strong", {}, "Enregistré (" + m.livraison.statut + ")"), h("p", {}, m.livraison.chemin))),
      h("p", {}, h("a", {class: "btn", href: "/api/missions/" + m.id + "/livrable"}, "Télécharger le plan enregistré")));
  } else if (m.livraison_possible) {   // le serveur est la seule autorité : pas d'indicateur => pas de bouton
    const msg = h("p", {class: "err", role: "alert"});
    const cb = h("input", {type: "checkbox", id: "relu"});
    const btn = h("button", {type: "button", class: "primary", id: "confirmer", disabled: true}, "Confirmer l'enregistrement");
    cb.addEventListener("change", () => { btn.disabled = !cb.checked; });
    btn.addEventListener("click", async () => {
      if (btn.disabled) return; btn.disabled = true; cb.disabled = true;   // double clic : désactivé aussitôt (le serveur garantit aussi l'idempotence)
      const r = await post("/api/missions/" + m.id + "/confirmer", {delivery_sha256: ap.delivery_sha256});
      if (!r.ok) { msg.textContent = "Enregistrement refusé : " + ((r.data && r.data.erreur) || r.status); cb.disabled = false; btn.disabled = !cb.checked; return; }
      suivre(box, id, my);
    });
    sec.append(h("label", {class: "check", for: "relu"}, cb, "J'ai relu l'aperçu exact ci-dessus"), btn, msg);
  }
  return sec;
}
function tour(m, t) {
  const pre = h("pre", {hidden: true, tabindex: "0"});
  const voir = (kind, label) => h("button", {type: "button", on: {click: async () => {
    const r = await api("/api/missions/" + m.id + "/" + kind + "/" + t.tour); pre.textContent = r.ok ? r.data.texte : "indisponible"; pre.hidden = false;
  }}}, label);
  const cov = Object.entries(t.couverture).map(([k, v]) => k + " : " + v).join(" · ");
  return h("article", {class: "card tour " + t.verdict}, h("div", {class: "row"}, h("strong", {}, "Plan " + t.tour), vbadge(t.verdict)),
    cov ? h("p", {class: "note"}, "Couverture — " + cov) : null,
    (t.relances["plan-writer"] || t.relances["plan-reviewer"]) ? h("p", {class: "note"}, "Relances techniques : rédacteur " + t.relances["plan-writer"] + ", relecteur " + t.relances["plan-reviewer"]) : null,
    h("ul", {class: "list"}, t.constats.map((f) => h("li", {}, "[" + f.gravite + "] " + f.texte))),
    h("div", {class: "row"}, voir("plan", "Voir le plan"), voir("revue", "Voir la revue")), pre);
}
function erreurs(m) {
  const items = m.erreurs_techniques.map((x) => h("li", {}, x.role + ", tour " + x.tour + ", tentative " + x.tentative + " (" + x.categorie + ") : " + x.cause + (x.recuperee ? " — récupérée par une relance" : " — non récupérée") + (x.journal ? " [journal " + x.journal + "]" : "")))
    .concat(m.incoherences_de_trace.map((x) => h("li", {}, "Incohérence de trace : " + x)));
  return h("section", {class: "card", id: "m-erreurs"}, h("h3", {}, "Erreurs techniques"), items.length ? h("ul", {class: "list"}, items) : h("p", {class: "note"}, "Aucune erreur technique ni incohérence de trace."));
}
function ecarts(m) {
  const SENS = {demande_refusee: "demande refusée par la plateforme (sans effet, visible)", execution_confirmee: "EXÉCUTION CONFIRMÉE — mission arrêtée", indetermine: "RÉSULTAT INDÉTERMINÉ — mission arrêtée"};
  return h("section", {class: "card", id: "m-ecarts"}, h("h3", {}, "Écarts comportementaux (outils interdits demandés)"),
    m.ecarts_comportementaux.length ? [h("ul", {class: "list"}, m.ecarts_comportementaux.map((x) => h("li", {}, x.role + ", tour " + x.tour + " : " + x.outil + " — " + (SENS[x.statut] || x.statut)))),
      h("p", {class: "note"}, "Tentative refusée par la plateforme : sans effet, la livraison reste possible. Une exécution interdite confirmée ou indéterminée arrête la mission sans aucune livraison.")] : h("p", {class: "note"}, "Aucun écart comportemental."));
}
function preuvesMission(m) {
  const pre = h("pre", {hidden: true, id: "m-preuve-texte", tabindex: "0"});
  const b = (kind, label) => h("button", {type: "button", id: "btn-" + kind, on: {click: async () => { const r = await api("/api/missions/" + m.id + "/" + kind); pre.textContent = JSON.stringify(r.data, null, 1); pre.hidden = false; }}}, label);
  return h("section", {class: "card"}, h("h3", {}, "Preuves de cette mission"), h("div", {class: "row"}, b("trace", "Voir la trace de mission"), b("audit", "Voir le recoupement trace/journaux")), pre);
}

// ---- preuves par campagne (jamais agrégées) --------------------------------------------------------------------------
async function preuves(root) {
  const r = await api("/api/campagnes"); const d = r.data;
  root.append(...intro("Preuves par campagne", "Chaque campagne, séparément.", d.avertissement),
    h("div", {class: "notice reveal", role: "note"}, h("span", {"aria-hidden": "true"}, "◉"), h("div", {}, h("strong", {}, "Simulé ou réel. "), "Ces campagnes sont des appels réels (un seul modèle, quelques passages). Les tests du pilote lui-même (tests/test_pilote.py) sont simulés ; l'essai navigateur (scripts/essai_pilote_reel.py) est réel.")),
    ...d.campagnes.map(campagne));
}
function campagne(c) {
  const ok = c.criteres_satisfaits;
  return h("article", {class: "card cmp reveal", id: "campagne-" + c.id}, h("div", {class: "row between"}, h("h2", {}, c.titre),
      h("span", {class: "v " + (ok ? "accepte" : "echec"), "data-campagne": c.id}, h("i", {"aria-hidden": "true"}, ok ? "✔" : "✖"), ok ? "Critères satisfaits" : "Critères non tous satisfaits")),
    h("p", {class: "note"}, "Commit testé : " + c.commit_teste), h("p", {}, c.perimetre),
    h("table", {}, h("thead", {}, h("tr", {}, ["Script", "Code de sortie", "Audit indépendant", "Échecs conservés"].map((x) => h("th", {scope: "col"}, x)))),
      h("tbody", {}, c.scripts.map((s) => h("tr", {}, h("td", {}, s.script), h("td", {}, String(s.code_sortie) + (s.code_sortie === 0 ? " (réussi)" : " (échec)")),
        h("td", {}, s.audit ? s.audit.missions + " missions, " + s.audit.appels_reels + " appels réels, " + s.audit.divergences.length + " divergence(s)" : "—"),
        h("td", {}, s.echecs.length || s.non_exerces.length ? h("ul", {class: "list"}, s.echecs.map((x) => h("li", {}, x)), s.non_exerces.map((x) => h("li", {}, "non exercé : " + x))) : "Aucun")))) ),
    h("p", {class: "note"}, c.remarque));
}

// ---- bibliothèque ----------------------------------------------------------------------------------------------------
async function bibliotheque(root) {
  const r = await api("/api/bibliotheque"); const comps = r.data.composants;
  const grid = h("div", {class: "grid c2", id: "grille"});
  const count = h("p", {class: "note", id: "biblio-compte", role: "status"});
  const draw = (q) => {
    const list = comps.filter((c) => (c.nom + " " + c.description).toLowerCase().includes(q.toLowerCase()));
    count.textContent = list.length ? list.length + " composant(s) affiché(s) sur " + comps.length + "." : "Aucun rôle ni règle ne correspond à « " + q + " ».";
    grid.replaceChildren(...list.map((c) =>
      h("article", {class: "card"}, h("div", {class: "row between"}, h("h3", {}, c.nom), h("span", {class: "v neutre"}, c.type)), h("p", {}, c.description || "Règles communes de la méthode PDCA."),
        h("p", {class: "hash"}, "sha256 " + c.sha256.slice(0, 16) + "…"), h("button", {type: "button", on: {click: () => ouvrir(c)}}, "Lire la source"))));
  };
  root.append(...intro("Bibliothèque", "Les rôles et le socle du moteur.", "Lecture seule : contenu exact des fichiers du dépôt utilisés par les missions."),
    h("label", {for: "recherche"}, "Rechercher"), h("input", {id: "recherche", type: "search", on: {input: (e) => draw(e.target.value)}}), count, h("div", {}, grid));
  draw("");
}
// ---- veille outils ---------------------------------------------------------------------------------------------------
async function veille(root) {
  const r = await api("/api/veille"); const v = r.data; const all = v.depots;
  const uniq = (f) => [...new Set(all.flatMap(f))].sort((a, b) => a.localeCompare(b, "fr"));
  const sel = (id, label, opts) => h("div", {}, h("label", {for: id}, label), h("select", {id, on: {change: draw}}, h("option", {value: ""}, "Tous"), ...opts.map((o) => h("option", {value: o}, o))));
  const count = h("p", {class: "note", id: "veille-compte", role: "status"});
  const rows = h("tbody", {id: "veille-lignes"});
  function draw() {
    const q = $("#veille-q").value.toLowerCase(), f = (id) => $("#" + id).value;
    const list = all.filter((d) => (!q || (d.nom + " " + d.utilite.join(" ")).toLowerCase().includes(q)) &&
      (!f("veille-prio") || d.priorite === f("veille-prio")) && (!f("veille-cat") || d.categorie === f("veille-cat")) &&
      (!f("veille-proj") || d.projets.includes(f("veille-proj"))) && (!f("veille-statut") || d.statut === f("veille-statut")) &&
      (!f("veille-pre") || (f("veille-pre") === "oui") === d.preselection));
    count.textContent = list.length + " dépôt(s) affiché(s) sur " + v.total + ".";
    rows.replaceChildren(...list.map((d) => h("tr", {},
      h("td", {}, d.lien ? h("a", {href: d.lien, target: "_blank", rel: "noopener noreferrer"}, d.nom) : h("span", {}, d.nom + " (lien absent)")),
      h("td", {}, d.categorie), h("td", {}, d.usage), h("td", {}, d.priorite), h("td", {}, d.statut),
      h("td", {}, d.licence_a_verifier ? "À vérifier" : d.licence), h("td", {}, d.projets.join("; ") || "—"),
      h("td", {}, h("span", {class: "v " + (d.preselection ? "accepte" : "neutre"), "data-presel": d.preselection ? "oui" : "non"}, h("i", {"aria-hidden": "true"}, d.preselection ? "✓" : "–"), d.preselection ? "PRÉSÉLECTIONNÉ" : "NON PRÉSÉLECTIONNÉ"),
        h("ul", {class: "list"}, ...[["licence_permissive", "licence permissive"], ["maintenu", "maintenu"], ["utilisable", "usage brique/outil"], ["besoin_identifie", "besoin identifié"]].map(([k, t]) => h("li", {}, (d.criteres[k] ? "✓ " : "✗ ") + t)))))));
  }
  root.append(...intro("Veille outils", "Outils open source candidats pour les prochains produits.", "Liste de propositions pour choisir : rien n’est installé, retenu ni validé."),
    h("p", {class: "note", id: "veille-avert"}, v.avertissement),
    h("div", {class: "grid c2"}, h("div", {}, h("label", {for: "veille-q"}, "Rechercher"), h("input", {id: "veille-q", type: "search", on: {input: draw}})),
      sel("veille-prio", "Priorité", ["Haute", "Moyenne", "Basse"]), sel("veille-cat", "Catégorie", uniq((d) => [d.categorie])),
      sel("veille-proj", "Projet concerné", uniq((d) => d.projets)), sel("veille-statut", "Statut", ["À tester", "Évalué"]),
      h("div", {}, h("label", {for: "veille-pre"}, "Présélection"), h("select", {id: "veille-pre", on: {change: draw}}, h("option", {value: ""}, "Tous"), h("option", {value: "oui"}, "Présélectionnés"), h("option", {value: "non"}, "Non présélectionnés")))),
    h("p", {class: "note", id: "veille-regle"}, "Règle de présélection (calculée côté serveur, sur valeurs déclarées non vérifiées) : " + v.regle_preselection + ". " + v.preselection + " dépôt(s) sur " + v.total + " la satisfont ; une présélection n’est ni un choix ni une validation."),
    count, h("div", {class: "scroll"}, h("table", {id: "veille-table"}, h("caption", {}, "Dépôts de veille"),
      h("thead", {}, h("tr", {}, ...["Dépôt", "Catégorie", "Usage prévu", "Priorité", "Statut", "Licence", "Projets", "Présélection"].map((t) => h("th", {scope: "col"}, t)))), rows)));
  draw();
}
function ouvrir(c) {
  $("#detail-title").textContent = c.nom; $("#detail-desc").textContent = c.description; $("#detail-hash").textContent = c.chemin + " · sha256 " + c.sha256; $("#detail-text").textContent = c.texte;
  $("#detail").showModal();
}
$("#logout").addEventListener("click", async () => { await post("/api/deconnexion", {}); route(); });
// Les versions précédentes gardaient le mot de passe EN CLAIR dans le navigateur (« Se souvenir ») : on l'efface. Rien n'y est plus écrit.
try { localStorage.removeItem("zakios_jeton"); } catch (_) { /* stockage indisponible */ }
$("#detail-close").addEventListener("click", () => $("#detail").close());
window.addEventListener("hashchange", route);
route();
