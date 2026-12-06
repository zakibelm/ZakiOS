# Interrupteurs ZAKIOS_ENVOIS et ZAKIOS_PLANIFIE (A4)

Idée reprise de FounderOS (interrupteurs d'écriture et de tâches planifiées coupés par défaut), réécrite pour ZakiOS.
Aucun code de FounderOS n'est copié.

| Interrupteur | Bloque | Par défaut |
|---|---|---|
| `ZAKIOS_ENVOIS` | tout envoi externe : courriel, publication, paiement, webhook | coupé |
| `ZAKIOS_PLANIFIE` | toute exécution planifiée d'agent | coupé |

## Règles

- Allumé **seulement** si la valeur est exactement `on` (casse et espaces ignorés). `1`, `true`, `oui` ou une faute
  de frappe laissent l'interrupteur coupé.
- Lecture : variables d'environnement d'abord, puis le fichier `.env` (chemin changeable par `ZAKIOS_ENV_FILE`).
  L'environnement l'emporte. `.env` et `*.env` sont ignorés par git.
- L'état est relu à chaque appel : couper un interrupteur prend effet tout de suite, sans redémarrage, pour le fichier
  comme pour l'environnement du processus.
- Le pilote expose l'état dans `GET /api/etat` (champ `interrupteurs`), derrière son jeton.

## Usage dans le code

```python
from zakios import interrupteurs as I

@I.garde(I.ENVOIS)
def publier(...):
    ...

I.exiger(I.PLANIFIE)   # lève interrupteurs.Bloque (PermissionError) si coupé
```

## Statut

- **Vérifié** : `tests/test_interrupteurs.py` (valeurs acceptées et refusées, priorité environnement/fichier, envoi
  tenté avec l'interrupteur coupé refusé et non exécuté, relecture à chaque appel, `.env` ignoré par git) et un test du
  pilote sur `/api/etat`.
- **À savoir** : à ce jour, ZakiOS n'a aucun envoi externe ni aucune exécution planifiée ; les missions du pilote sont
  lancées à la main. Ce module est donc la porte obligatoire pour le premier code qui en ajoutera. Il ne bloque rien
  d'existant parce que rien d'existant n'envoie ni ne planifie.
- **Non vérifié** : le lien avec le Centre de contrôle (artefact claude.ai). La console a ses propres interrupteurs
  et ne peut pas joindre le VPS ; les deux ne sont pas synchronisés.
