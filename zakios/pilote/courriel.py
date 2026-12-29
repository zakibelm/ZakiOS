"""Courriel de réinitialisation du mot de passe, envoyé à la seule adresse réglée sur le serveur (jamais choisie par le visiteur).

Vérifier les réglages : `python3 -m zakios.pilote.courriel` envoie un message d'essai."""
import smtplib
import ssl
import sys
from email.message import EmailMessage

from .config import Config

DELAI = 20


def envoyer(cfg, sujet, texte):
    """Connexion toujours chiffrée, certificat vérifié : TLS direct sur 465, sinon STARTTLS obligatoire."""
    m = EmailMessage()
    m["Subject"], m["From"], m["To"] = sujet, cfg.smtp_user, cfg.admin_email
    m.set_content(texte)
    ctx = ssl.create_default_context()
    if cfg.smtp_port == 465:
        client = smtplib.SMTP_SSL(cfg.smtp_host, cfg.smtp_port, timeout=DELAI, context=ctx)
    else:
        client = smtplib.SMTP(cfg.smtp_host, cfg.smtp_port, timeout=DELAI)
    with client as s:
        if cfg.smtp_port != 465:
            s.starttls(context=ctx)
        s.login(cfg.smtp_user, cfg.smtp_password)
        s.send_message(m)


def message_oubli(cfg, code, minutes):
    return ("Bonjour,\n\nUne réinitialisation du mot de passe ZakiOS a été demandée. Pour en choisir un nouveau, ouvrez ce lien "
            "(valable %d minutes, une seule fois) :\n\n%s/#/reinitialiser/%s\n\n"
            "Si vous n'avez rien demandé, ignorez ce message : votre mot de passe ne change pas.\n" % (minutes, cfg.public_url, code))


def main():
    cfg = Config.from_env()
    if not cfg.oubli_actif():
        sys.exit("Réglages incomplets : voir docs/PILOTE.md, « Mot de passe oublié »")
    try:
        envoyer(cfg, "ZakiOS : message d'essai", "Les réglages de courriel du pilote ZakiOS fonctionnent.\n")
    except (OSError, smtplib.SMTPException) as exc:      # le détail du serveur peut contenir l'adresse : type et code seulement
        sys.exit("Échec de l'envoi : %s %s" % (type(exc).__name__, getattr(exc, "smtp_code", "")))
    print("Message d'essai envoyé.")


if __name__ == "__main__":
    main()
