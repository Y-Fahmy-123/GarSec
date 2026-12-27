import json
import re
import socketserver
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import psycopg
import pytest
from decimal import Decimal
from psycopg.rows import dict_row

from src.db.database import Database, ReconciliationDatabase
from src.files import FileStore
from src.mail import Mailer
from src.rendering import Renderer
from src.tax import Tax


def settings(user):
    return {"host": "postgres", "port": 5432, "dbname": "duebird", "user": user, "password": "test"}


@pytest.fixture(scope="session", autouse=True)
def schema():
    """The deployed role definitions and the real migrations."""
    with psycopg.connect(**settings("postgres"), autocommit=True) as connection:
        for path in sorted(Path("/sql/roles").glob("*.sql")):
            text = re.sub(r"^\\getenv.*$", "", path.read_text(), flags=re.M)
            connection.execute(re.sub(r":'\w+'", "'test'", text).replace(":DBNAME", "duebird"))
    with psycopg.connect(**settings("duebird_migrator")) as connection:
        connection.execute("CREATE TABLE schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())")
        for path in sorted(Path("/sql/migrations").glob("*.sql")):
            connection.execute(path.read_text())
            connection.execute("INSERT INTO schema_migrations (name) VALUES (%s)", [path.name])


class World:
    """Looks at and changes rows as the administrator, past row-level security."""

    def __init__(self):
        self.connection = psycopg.connect(**settings("postgres"), autocommit=True, row_factory=dict_row)
        self.connection.execute("TRUNCATE organizations, users, provider_events, reconciliation_runs CASCADE")

    def sql(self, text, *values):
        cursor = self.connection.execute(text, values)
        return cursor.fetchall() if cursor.description else []

    def organization(self, name="Nile Design"):
        row = self.sql("INSERT INTO organizations (name) VALUES (%s) RETURNING id", name)[0]
        user = self.sql("INSERT INTO users (keycloak_subject, email, display_name) VALUES (%s, 'o@x.test', 'O') RETURNING id", str(uuid.uuid4()))[0]
        return {"id": row["id"], "user": user["id"]}

    def invoice(self, organization, total=2500, status="draft"):
        return self.sql(
            """INSERT INTO invoices (organization_id, number, due_date, subtotal, tax, total, created_by, status, issued_at, notes)
               VALUES (%s, %s, '2027-01-31', %s, 0, %s, %s, %s, CASE WHEN %s = 'draft' THEN NULL ELSE now() END, '<b>note</b>') RETURNING *""",
            organization["id"], f"INV-{uuid.uuid4().hex[:6]}", total, total, organization["user"], status, status)[0]

    def send(self, organization, invoice, recipient="payer@x.test"):
        row = self.sql("INSERT INTO invoice_sends (organization_id, invoice_id, requested_by, recipient) VALUES (%s, %s, %s, %s) RETURNING public_id",
                       organization["id"], invoice["id"], organization["user"], recipient)[0]
        return str(row["public_id"])

    def send_row(self, send_id):
        return self.sql("SELECT * FROM invoice_sends WHERE public_id = %s", send_id)[0]

    def invoice_row(self, invoice):
        return self.sql("SELECT * FROM invoices WHERE id = %s", invoice["id"])[0]


@pytest.fixture
def world():
    world = World()
    yield world
    world.connection.close()


@pytest.fixture
def database():
    return Database(settings("duebird_worker"))


@pytest.fixture
def recon_database():
    return ReconciliationDatabase(settings("duebird_recon"))


class NoTax:
    """For tests about something else: an honest provider, somewhere without tax."""
    def tax_on(self, subtotal, currency):
        return Tax(0, Decimal(0), "AE", "Nowhere")


@pytest.fixture
def no_tax():
    return NoTax()


@pytest.fixture
def files():
    return FileStore("http://files:9000", "duebird", "duebird-worker", "worker-password")


@pytest.fixture
def renderer():
    return Renderer("http://renderer:9000")


class FakeSmtp(socketserver.ThreadingTCPServer):
    """A mail server that can refuse, or hang up after it has taken the message."""
    allow_reuse_address = daemon_threads = True

    def __init__(self):
        super().__init__(("127.0.0.1", 0), SmtpConnection)
        self.messages, self.rcpt_answer, self.data_answer = [], "250 ok", "250 ok"


class SmtpConnection(socketserver.StreamRequestHandler):
    def handle(self):
        say = lambda text: self.wfile.write(text.encode() + b"\r\n")
        say("220 fake")
        while line := self.rfile.readline():
            command = line.decode().strip().upper()
            if command.startswith("RCPT"):
                say(self.server.rcpt_answer)
            elif command == "DATA":
                say("354 go on")
                content = b""
                while (part := self.rfile.readline()) != b".\r\n":
                    content += part
                self.server.messages.append(content)
                if self.server.data_answer is None:
                    return
                say(self.server.data_answer)
            elif command == "QUIT":
                return say("221 bye")
            else:
                say("250 ok")


@pytest.fixture
def smtp():
    with FakeSmtp() as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        yield server
        server.shutdown()


@pytest.fixture
def mailer(smtp):
    return Mailer("127.0.0.1", smtp.server_address[1], "no-reply@duebird.test")


@pytest.fixture
def web():
    """A small web server. Set `web.answer(handler)`; `web.requests` lists the paths asked for."""
    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            server.requests.append((self.path, self.headers.get("Authorization")))
            server.answer(self)

        def do_POST(self):
            server.bodies.append(self.rfile.read(int(self.headers["Content-Length"])))
            self.do_GET()

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    server.requests, server.bodies, server.origin = [], [], f"http://127.0.0.1:{server.server_port}"
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield server
    server.shutdown()


def answer_json(handler, value, status=200, headers=()):
    body = json.dumps(value).encode()
    handler.send_response(status)
    for name, content in headers:
        handler.send_header(name, content)
    handler.send_header("Content-Length", str(len(body)))
    handler.end_headers()
    handler.wfile.write(body)


@pytest.fixture
def logs(capfd):
    def read():
        return [json.loads(line) for line in capfd.readouterr().err.splitlines() if line.startswith("{")]
    return read
