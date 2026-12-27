"""Makes an invoice's PDF (PDF-1): the row, to HTML, to the renderer, to the file store.

Running it twice is harmless (SC-X.13): the file has the row's own ID, and an issued
invoice never changes, so a second copy writes the same document to the same place."""
from .documents.template import invoice_html
from .http.safe_client import OutboundError, SafeClient
from .log import log

MAX_ATTEMPTS = 3


class RenderingFailed(Exception):
    pass


class Renderer:
    """The renderer container. It gets one document and has no way to anything else."""

    def __init__(self, url):
        self._url = url.rstrip("/")
        # Longer than the renderer's own limit of 15 seconds, and a turn or two in its queue.
        self._client = SafeClient([self._url], internal=True, total_seconds=60, max_bytes=10 * 1024 * 1024)

    def pdf(self, html):
        status, content = self._client.request("POST", f"{self._url}/render", {"Content-Type": "text/html; charset=utf-8"}, html.encode())
        if status != 200 or not content.startswith(b"%PDF-"):
            raise RenderingFailed
        return content


def render_pdf(database, files, renderer, pdf_id):
    organization_id = database.organization_of_pdf(pdf_id)
    if organization_id is None:
        log("invoice.pdf_ignored", pdfId=pdf_id, reason="missing")
        return
    with database.pdfs(organization_id) as pdfs:
        pdf = pdfs.queued(pdf_id)
        content = pdf and pdfs.content(pdf["invoice_id"])
        if pdf and not content:
            pdfs.finish(pdf, "failed")
    if not content:
        log("invoice.pdf_ignored", pdfId=pdf_id, reason="not_issued" if pdf else "not_queued")
        return
    try:
        seller = content["seller"]
        logo = files.logo(seller["public_id"], seller["logo_id"]) if seller["logo_id"] else None
        files.add_pdf(seller["public_id"], pdf["public_id"], renderer.pdf(invoice_html(content, logo)))
    except (OutboundError, RenderingFailed) as error:
        attempt = pdf["attempts"] + 1
        with database.pdfs(organization_id) as pdfs:
            if attempt >= MAX_ATTEMPTS:
                pdfs.finish(pdf, "failed")
            else:
                pdfs.try_later(pdf, minutes=2 ** attempt)
        log("invoice.pdf_failed", pdfId=pdf_id, attempt=attempt, reason=getattr(error, "code", "rendering"),
            **({"alert": True} if attempt >= MAX_ATTEMPTS else {}))
        return
    with database.pdfs(organization_id) as pdfs:
        pdfs.finish(pdf, "ready")
    log("invoice.pdf_ready", pdfId=pdf_id)
