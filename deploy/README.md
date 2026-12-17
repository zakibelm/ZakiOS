# Déployer le pilote (à faire sur un hôte avec processus persistant)

Manquant dans l'environnement de développement (donc **non déployé**) : un hôte joignable en HTTPS, `ANTHROPIC_API_KEY`
(ou CLI `claude` connecté) pour les appels réels, et `ZAKIOS_PILOT_TOKEN` choisi par vous.

## Avec Docker Compose (recommandé)

```bash
# 1. Créer les volumes s'ils n'existent pas encore
docker volume create zakios-data
docker volume create zakios-claude

# 2. Renseigner les secrets
# Mode jeton seul (legacy) : jeton >= 16 caractères
sudo mkdir -p /etc/zakios
echo "ZAKIOS_PILOT_TOKEN=<jeton >=16 chars>" | sudo tee /etc/zakios/pilote.env

# Mode login/mdp (recommandé) : identifiant + mot de passe >= 8 caractères
sudo bash -c 'cat >> /etc/zakios/pilote.env <<EOF
ZAKIOS_PILOT_USERNAME=<identifiant>
ZAKIOS_PILOT_TOKEN=<mot de passe >=8 chars>
EOF'

# 3. Construire et lancer
PINNED_COMMIT=$(python3 -c "import json;print(next(s['commit'] for s in json.load(open('sources.json'))['sources'] if s['repo']=='zakibelm/ZakiOS'))") \
  docker compose -f deploy/docker-compose.yml up -d --build

# 4. Vérifier
curl http://127.0.0.1:8790/api/sante
```

Si la connexion Claude est perdue après un rebuild :
```bash
docker exec -it zakios-pilote claude login
```

## Avec docker run (manuel)

1. `docker build --build-arg PINNED_COMMIT=$(python3 -c "import json;print(next(s['commit'] for s in json.load(open('sources.json'))['sources'] if s['repo']=='zakibelm/ZakiOS'))") -f deploy/Dockerfile -t zakios-pilote .`
2. `docker run -d --name zakios-pilote --restart=always -p 127.0.0.1:8790:8787 --env-file /etc/zakios/pilote.env -v zakios-data:/var/lib/zakios-pilote -v zakios-claude:/home/pilote/.claude zakios-pilote`
3. Proxy HTTPS devant le port 8790 (nginx : `proxy_pass http://127.0.0.1:8790;`).
4. Vérifier : `curl http://127.0.0.1:8790/api/sante` puis rejouer `scripts/essai_pilote_reel.py` contre l'URL.

Le serveur est une seule instance (état sur disque) : pas de multi-réplica.

> **Volume `zakios-claude`** : persiste la connexion `claude login` entre reconstructions — ne pas l'omettre.
