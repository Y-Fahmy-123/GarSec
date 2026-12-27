-- Logos, tax and invoice PDFs (PDF-1). Runs as duebird_migrator. The renderer has
-- no role here and never will: it gets HTML and nothing else (ADR-006).

-- The file is logos/{organizations.public_id}/{logo_id} in the file store (ADR-011).
ALTER TABLE organizations
  ADD COLUMN logo_id uuid,
  ADD COLUMN logo_type text CHECK (logo_type IN ('image/png', 'image/jpeg')),
  ADD CHECK ((logo_id IS NULL) = (logo_type IS NULL));

-- What the tax provider answered, checked. Empty until the invoice is sent. The
-- name is the provider's text, so it's escaped wherever it's shown.
ALTER TABLE invoices
  ADD COLUMN tax_rate numeric(6, 4) CHECK (tax_rate BETWEEN 0 AND 50), -- percent
  ADD COLUMN tax_jurisdiction_code text,
  ADD COLUMN tax_jurisdiction text CHECK (char_length(tax_jurisdiction) BETWEEN 1 AND 100),
  ADD CHECK (num_nulls(tax_rate, tax_jurisdiction_code, tax_jurisdiction) IN (0, 3));

-- Why a failed send failed, for the person who asked for it.
ALTER TABLE invoice_sends ADD COLUMN error text CHECK (error IN ('tax_unavailable', 'email_refused'));

-- A request for an invoice's PDF, and then the PDF itself. The file is
-- pdfs/{organizations.public_id}/{public_id}. Only issued invoices have one, and
-- what an issued invoice says never changes, so one is enough.
CREATE TABLE invoice_pdfs (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  invoice_id      bigint NOT NULL,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'ready', 'failed')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
  requested_at    timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id)
);
CREATE UNIQUE INDEX invoice_pdfs_current_idx ON invoice_pdfs (organization_id, invoice_id) WHERE status IN ('queued', 'ready');
CREATE INDEX invoice_pdfs_due_idx ON invoice_pdfs (next_attempt_at) WHERE status = 'queued';
ALTER TABLE invoice_pdfs ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON invoice_pdfs
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- As in 005, and now also: once an invoice is issued, its amounts stay as they are.
CREATE OR REPLACE FUNCTION guard_invoice_status() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'duebird_api'
       AND (NEW.status <> 'draft' OR NEW.amount_paid <> 0 OR NEW.amount_credited <> 0 OR NEW.issued_at IS NOT NULL) THEN
      RAISE insufficient_privilege USING MESSAGE = 'permission denied: a new invoice is an unpaid draft';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.status <> OLD.status AND NOT (CASE current_user
      WHEN 'duebird_api' THEN NEW.status = 'void'
      WHEN 'duebird_worker' THEN OLD.status = 'draft' AND NEW.status = 'sent'
      WHEN 'duebird_payments' THEN OLD.status IN ('sent', 'partially_paid') AND NEW.status IN ('partially_paid', 'paid')
      ELSE true END) THEN
    RAISE insufficient_privilege USING MESSAGE = 'permission denied: this role may not set that invoice status';
  END IF;
  IF OLD.status <> 'draft' AND current_user IN ('duebird_api', 'duebird_worker', 'duebird_payments')
     AND (NEW.subtotal, NEW.tax, NEW.total, NEW.currency, NEW.tax_rate, NEW.tax_jurisdiction_code, NEW.tax_jurisdiction)
         IS DISTINCT FROM (OLD.subtotal, OLD.tax, OLD.total, OLD.currency, OLD.tax_rate, OLD.tax_jurisdiction_code, OLD.tax_jurisdiction) THEN
    RAISE insufficient_privilege USING MESSAGE = 'permission denied: the amounts of an issued invoice are final';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION resolve_invoice_pdf(pdf uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT p.organization_id FROM public.invoice_pdfs p WHERE p.public_id = pdf $$;

-- Like take_due_invoice_sends in 005.
CREATE FUNCTION take_due_invoice_pdfs(at_most integer) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    UPDATE public.invoice_pdfs SET next_attempt_at = now() + interval '10 minutes'
     WHERE id IN (SELECT p.id FROM public.invoice_pdfs p WHERE p.status = 'queued' AND p.next_attempt_at <= now()
                   ORDER BY p.next_attempt_at LIMIT at_most FOR UPDATE SKIP LOCKED)
    RETURNING public_id $$;
REVOKE ALL ON FUNCTION resolve_invoice_pdf(uuid), take_due_invoice_pdfs(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_invoice_pdf(uuid), take_due_invoice_pdfs(integer) TO duebird_worker;

GRANT UPDATE (logo_id, logo_type) ON organizations TO duebird_api;
GRANT UPDATE (tax_rate, tax_jurisdiction_code, tax_jurisdiction) ON invoices TO duebird_api; -- a changed draft loses its tax
GRANT SELECT ON invoice_pdfs TO duebird_api;
GRANT INSERT (organization_id, invoice_id) ON invoice_pdfs TO duebird_api;

GRANT SELECT (public_id, logo_id, logo_type) ON organizations TO duebird_worker;
-- What an invoice shows about the customer, and all that outlives them (SC-CUS-1.2).
GRANT SELECT (id, organization_id, name, tax_id) ON customers TO duebird_worker;
GRANT SELECT ON invoice_line_items TO duebird_worker;
GRANT SELECT (customer_id, customer_name, customer_tax_id, subtotal, tax, notes, tax_rate, tax_jurisdiction_code, tax_jurisdiction) ON invoices TO duebird_worker;
GRANT UPDATE (tax, total, tax_rate, tax_jurisdiction_code, tax_jurisdiction) ON invoices TO duebird_worker;
GRANT UPDATE (error) ON invoice_sends TO duebird_worker;
GRANT SELECT ON invoice_pdfs TO duebird_worker;
GRANT UPDATE (status, attempts, next_attempt_at, finished_at) ON invoice_pdfs TO duebird_worker;
