"""Configuration du pilote (variables d'environnement, jamais exposées au navigateur)."""
import os
from dataclasses import dataclass, field


@dataclass
class Config:
    data_dir: str
    sources_root: str
    token: str = ""                    # ZAKIOS_PILOT_TOKEN : mot de passe (>= 8 car. avec identifiant, >= 16 sans) ; jamais journalisé ; remplacé par celui choisi dans l'interface (motdepasse.py)
    username: str = ""                 # ZAKIOS_PILOT_USERNAME : identifiant ; si défini, active le formulaire login/mdp
    simulation: bool = False           # rôles simulés : aucun appel à un modèle (affiché comme tel dans l'interface)
    model: str = "sonnet"
    claude_bin: str = "claude"
    host: str = "127.0.0.1"
    port: int = 8787
    max_concurrent: int = 1            # missions simultanées (les autres reçoivent 429)
    mission_timeout: int = 1200        # durée maximale d'une mission (s)
    call_timeout: int = 420            # durée maximale d'un appel de rôle (s)
    max_calls: int = 10                # appels de rôles maximum par mission (tentatives techniques comprises)
    max_missions_per_hour: int = 12
    max_request_chars: int = 2000
    max_criteria: int = 8
    max_criterion_chars: int = 300
    max_body_bytes: int = 16384
    session_ttl: int = 8 * 3600
    remember_ttl: int = 30 * 86400     # case « Se souvenir sur cet appareil » : session de 30 jours (cookie HttpOnly)
    login_failures_max: int = 5        # par adresse et par fenêtre de 10 minutes
    secure_cookie: bool = False        # True derrière HTTPS (ajoute aussi l'en-tête HSTS)
    trusted_proxies: tuple = ("127.0.0.1", "::1")   # seuls ces pairs peuvent fournir X-Real-IP (ZAKIOS_PILOT_TRUSTED_PROXIES, séparés par des virgules)
    # Mot de passe oublié (facultatif, tous requis pour l'activer) : l'adresse et l'URL viennent du serveur, jamais du visiteur
    admin_email: str = ""              # ZAKIOS_PILOT_ADMIN_EMAIL : seule destinataire possible
    public_url: str = ""               # ZAKIOS_PILOT_URL : adresse https du pilote, utilisée dans le lien
    smtp_host: str = ""                # ZAKIOS_PILOT_SMTP_HOST
    smtp_port: int = 465               # ZAKIOS_PILOT_SMTP_PORT
    smtp_user: str = ""                # ZAKIOS_PILOT_SMTP_USER : compte d'envoi et expéditeur
    smtp_password: str = field(default="", repr=False)   # ZAKIOS_PILOT_SMTP_PASSWORD
    extra: dict = field(default_factory=dict)

    @staticmethod
    def from_env(**over):
        env = os.environ
        cfg = Config(data_dir=over.pop("data_dir", env.get("ZAKIOS_PILOT_DATA", "./pilote-data")),
                     sources_root=over.pop("sources_root", env.get("ZAKIOS_SOURCES_ROOT", "/home/claude")),
                     token=env.get("ZAKIOS_PILOT_TOKEN", ""),
                     username=env.get("ZAKIOS_PILOT_USERNAME", ""),
                     simulation=env.get("ZAKIOS_PILOT_SIMULATION", "") == "1",
                     model=env.get("ZAKIOS_PILOT_MODEL", "sonnet"),
                     admin_email=env.get("ZAKIOS_PILOT_ADMIN_EMAIL", "").strip(),
                     public_url=env.get("ZAKIOS_PILOT_URL", "").strip().rstrip("/"),
                     smtp_host=env.get("ZAKIOS_PILOT_SMTP_HOST", "").strip(),
                     smtp_port=int(env.get("ZAKIOS_PILOT_SMTP_PORT", "") or 465),
                     smtp_user=env.get("ZAKIOS_PILOT_SMTP_USER", "").strip(),
                     smtp_password=env.get("ZAKIOS_PILOT_SMTP_PASSWORD", ""),
                     claude_bin=env.get("ZAKIOS_CLAUDE_BIN", "claude"),
                     secure_cookie=env.get("ZAKIOS_PILOT_SECURE_COOKIE", "") == "1")
        extra = tuple(x.strip() for x in env.get("ZAKIOS_PILOT_TRUSTED_PROXIES", "").split(",") if x.strip())
        if extra:
            cfg.trusted_proxies = cfg.trusted_proxies + extra
        for k, v in over.items():
            setattr(cfg, k, v)
        return cfg

    def oubli_actif(self):
        return bool(self.username and self.admin_email and self.smtp_host and self.smtp_user and self.smtp_password
                    and self.public_url.startswith("https://"))

    def validate(self):
        min_len = 8 if self.username else 16
        if len(self.token) < min_len:
            raise SystemExit("ZAKIOS_PILOT_TOKEN absent ou trop court (>= %d caractères) : le pilote refuse de démarrer sans accès protégé" % min_len)
