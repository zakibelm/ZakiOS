# Les 7 commandes Claude Code à connaître

Guide pour les personnes qui utilisent Claude Code dans un terminal. Il n'ajoute aucune capacité au moteur ni au pilote ZakiOS.

**Vérifié le 2026-12-29** dans la documentation officielle (liens en bas). Ces commandes changent souvent : tape `/` dans Claude Code pour voir celles de ta version. Les prompts sont des exemples à adapter ; ils n'ont pas été mesurés par un essai ZakiOS.

## En un coup d'œil

| Moment | Commande | À quoi elle sert |
|---|---|---|
| Nouveau projet | `/init` | Créer un `CLAUDE.md` de départ |
| Avant de coder | `/plan` | Obtenir un plan avant tout changement |
| Session longue | `/context` | Voir ce qui remplit le contexte |
| Même tâche, trop d'historique | `/compact` | Résumer la conversation et continuer |
| Nouvelle tâche | `/clear` | Repartir d'un contexte vide |
| Mauvaise direction | `/rewind` | Revenir à un point précédent |
| Avant de fusionner | `/code-review` | Chercher les bugs dans les changements |

## Les commandes, avec un exemple

### 1. `/init` : donner les règles du projet

```text
/init
```

Relis ensuite le fichier et enlève le superflu :

```text
Relis CLAUDE.md. Retire ce que tu peux déduire du code, garde les commandes de test et les règles non évidentes. Vise moins de 200 lignes.
```

La documentation conseille de rester **sous 200 lignes** : un fichier plus long coûte du contexte et ses règles sont moins bien suivies.

### 2. `/plan` : réfléchir avant de modifier

```text
/plan ajoute l'export CSV des factures. Critères : C1 montants en $ CAD, C2 accents lisibles dans Excel, C3 un test par critère.
```

Critique le plan avant de l'accepter : « Quel critère n'a pas de vérification concrète ? »

### 3. `/context` : voir ce qui prend de la place

```text
/context
```

Affiche l'occupation du contexte et des suggestions. `/context all` donne le détail complet.

### 4. `/compact` : résumer sans changer de tâche

```text
/compact garde les décisions d'API, les fichiers modifiés et les commandes de test
```

Précise toujours ce qu'il faut garder. Claude Code compacte aussi tout seul avant que le contexte soit plein.

### 5. `/clear` : changer de tâche

```text
/clear export-csv
```

Le nom sert à retrouver l'ancienne conversation avec `/resume`. À utiliser entre deux tâches sans rapport, ou **après deux corrections ratées** : repars avec un meilleur prompt qui intègre ce que tu as appris.

### 6. `/rewind` : annuler une mauvaise direction

```text
/rewind
```

Choisis le message, puis ce qu'il faut restaurer : la conversation, le code ou les deux.

**Limite** : un fichier modifié seulement par une commande Bash n'est pas suivi. `/rewind` ne remplace pas Git : fais un commit avant une étape risquée.

### 7. `/code-review` : chercher les bugs

```text
/code-review high
```

Relit les changements en cours. On peut aussi donner un numéro de pull request, une branche ou un chemin. `--fix` applique les corrections : relis-les ensuite avec `/diff`.

## Travailler en boucle : `/goal` et `/loop`

| Commande | La boucle continue… | Exemple |
|---|---|---|
| `/goal` | jusqu'à ce qu'une condition soit remplie | `/goal tous les tests de tests/ passent et git status est propre, ou arrête après 10 tours` |
| `/loop` | à intervalle régulier, session ouverte | `/loop 5m vérifie si le déploiement est terminé` |

Donne à `/goal` **une fin mesurable et une limite de tours**. L'évaluateur ne lance aucune commande : il juge sur ce que Claude a montré dans la conversation.

## À ne pas recopier des antisèches

| Affirmation courante | Ce que dit la vérification |
|---|---|
| `/autodream` range la mémoire | Absente de la liste officielle des commandes |
| `/ralph-loop` est intégrée | Absente de la liste officielle ; voir `/goal` et `/loop` |
| `/agents` ouvre un gestionnaire | Affiche un rappel depuis les versions postérieures à 2.1.197 ; demande l'agent à Claude ou modifie `.claude/agents/` |
| Lancer `/compact` à 70 % | Seuil non trouvé dans les pages consultées |

## Une séance type

1. `/plan` avec des critères d'acceptation, puis critique du plan.
2. Claude réalise le plan ; `/rewind` s'il part dans une mauvaise direction.
3. Tests, puis `/code-review`, puis `/diff`.
4. Commit, puis `/clear` avant la tâche suivante.

C'est la méthode PDCA du Socle (`socle/REGLES.md`) : planifier, exécuter, vérifier, agir.

## Sources

- Commandes : <https://code.claude.com/docs/en/commands>
- Bonnes pratiques : <https://code.claude.com/docs/en/best-practices>
- `CLAUDE.md` et mémoire : <https://code.claude.com/docs/en/memory>
- Retour arrière et limites : <https://code.claude.com/docs/en/checkpointing>
- Objectifs : <https://code.claude.com/docs/en/goal>
- Boucles : <https://code.claude.com/docs/en/scheduled-tasks>
