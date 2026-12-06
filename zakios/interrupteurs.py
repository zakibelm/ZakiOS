"""Interrupteurs globaux ZakiOS, coupés par défaut (adaptation A4 du SOP FounderOS → ZakiOS).

- ZAKIOS_ENVOIS : tout envoi externe (courriel, publication, paiement, webhook).
- ZAKIOS_PLANIFIE : toute exécution planifiée d'agent.

Règle : un interrupteur n'est allumé que si sa valeur est exactement « on » (casse et espaces ignorés).
Toute autre valeur, absente, vide, « 1 », « true » ou « oui » comprise, le laisse coupé : en cas de doute, rien ne part.

Source : variables d'environnement, puis un fichier `.env` (jamais commité) pour les noms absents de l'environnement.
L'environnement l'emporte toujours sur le fichier.

Tout code qui envoie vers l'extérieur ou exécute un agent sans action humaine directe doit passer par `exiger()`
ou le décorateur `garde()`. Ce module ne décide rien d'autre : il refuse, et dit pourquoi.
"""
import functools
import os

ENVOIS = "ZAKIOS_ENVOIS"
PLANIFIE = "ZAKIOS_PLANIFIE"
NOMS = (ENVOIS, PLANIFIE)
FICHIER_DEFAUT = ".env"


class Bloque(PermissionError):
    """Action refusée parce que son interrupteur est coupé."""

    def __init__(self, nom):
        self.nom = nom
        super().__init__("%s est coupé : action refusée. Pour l'autoriser, mettre %s=on (environnement ou .env)." % (nom, nom))


def _verifier_nom(nom):
    if nom not in NOMS:
        raise ValueError("interrupteur inconnu : %r (connus : %s)" % (nom, ", ".join(NOMS)))


def lire_fichier(chemin):
    """Lit un fichier .env simple (NOM=valeur, # commentaires). Absent ou illisible : aucune valeur."""
    valeurs = {}
    try:
        with open(chemin, encoding="utf-8") as fh:
            for ligne in fh:
                ligne = ligne.strip()
                if not ligne or ligne.startswith("#") or "=" not in ligne:
                    continue
                if ligne.startswith("export "):
                    ligne = ligne[len("export "):]
                nom, _, val = ligne.partition("=")
                valeurs[nom.strip()] = val.strip().strip("\"'")
    except OSError:
        pass
    return valeurs


def etat(env=None, fichier=None):
    """Renvoie {nom: True/False} pour chaque interrupteur. True seulement pour la valeur « on »."""
    env = os.environ if env is None else env
    chemin = fichier if fichier is not None else env.get("ZAKIOS_ENV_FILE", FICHIER_DEFAUT)
    depuis_fichier = lire_fichier(chemin) if chemin else {}
    out = {}
    for nom in NOMS:
        val = env.get(nom)
        if val is None:
            val = depuis_fichier.get(nom, "")
        out[nom] = str(val).strip().lower() == "on"
    return out


def autorise(nom, env=None, fichier=None):
    _verifier_nom(nom)
    return etat(env, fichier)[nom]


def exiger(nom, env=None, fichier=None):
    """Lève Bloque si l'interrupteur est coupé."""
    if not autorise(nom, env, fichier):
        raise Bloque(nom)


def garde(nom):
    """Décorateur : la fonction ne s'exécute que si l'interrupteur est allumé au moment de l'appel."""
    _verifier_nom(nom)

    def deco(fn):
        @functools.wraps(fn)
        def wrapper(*args, **kwargs):
            exiger(nom)
            return fn(*args, **kwargs)
        return wrapper
    return deco
