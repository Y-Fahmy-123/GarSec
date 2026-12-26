"""The only way the worker sends email. Plain text, so nothing a customer typed can
become markup or a disguised link."""
import smtplib
import unicodedata
from email.message import EmailMessage
from email.policy import SMTP


class NotDelivered(Exception):
    """The mail server didn't take the message, so trying again is safe."""

    def __init__(self, permanent=False):
        super().__init__()
        self.permanent = permanent


class MaybeDelivered(Exception):
    """The connection broke after the message left. Trying again could send it twice."""


def one_line(text):
    """Text from a customer: no line breaks, and no invisible or direction-changing
    characters to dress it up with."""
    return " ".join("".join(" " if unicodedata.category(char)[0] in "CZ" else char for char in text).split())


class Mailer:
    def __init__(self, host, port, sender):
        self._host, self._port, self._sender = host, port, sender

    def send(self, recipient, subject, lines):
        try:
            message = EmailMessage(policy=SMTP)
            message["From"], message["Subject"] = self._sender, subject
            message["To"] = recipient
            message.set_content("\n\n".join(lines) + "\n")
            content = message.as_bytes()
        except (ValueError, IndexError):
            raise NotDelivered(permanent=True) from None
        smtp = None
        try:
            try:
                smtp = smtplib.SMTP(self._host, self._port, timeout=10)
                smtp.ehlo_or_helo_if_needed()
                for code, _ in (smtp.mail(self._sender), smtp.rcpt(recipient)):
                    if code not in (250, 251):
                        raise NotDelivered(permanent=code >= 500)
            except (OSError, smtplib.SMTPException):
                raise NotDelivered from None
            try:
                code, _ = smtp.data(content)
            except smtplib.SMTPDataError as error:
                raise NotDelivered(permanent=error.smtp_code >= 500) from None
            except (OSError, smtplib.SMTPException):
                raise MaybeDelivered from None
            if code != 250:
                raise NotDelivered(permanent=code >= 500)
        finally:
            if smtp:
                smtp.close()
