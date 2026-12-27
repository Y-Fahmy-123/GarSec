-- Sending invoices (INV-2), paying them (PAY-1, PAY-2) and reconciliation
-- (PAY-3). Runs as duebird_migrator. Needs the roles of
-- deploy/duebird-data/files/11-duebird-service-roles.sql.
--
--   duebird_api       asks for a send, and opens checkouts
--   duebird_worker    sends (worker-general)
--   duebird_payments  records provider events (the API's payment event handler)
--   duebird_recon     compares and alerts (worker-money)
--
-- As before, each tenant table's policy fails when no organization is set.

-- A send that a person asked for and the API authorized (SC-X.14). The job only
-- names the row; everything the worker does comes from here.
CREATE TABLE invoice_sends (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  invoice_id      bigint NOT NULL,
  requested_by    bigint NOT NULL REFERENCES users (id),
  -- The address as it was when the send was authorized. Emptied when the
  -- customer is deleted (SC-CUS-1.2).
  recipient       text,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  -- The worker stopped halfway, so the email may or may not have gone out.
  uncertain       boolean NOT NULL DEFAULT false,
  attempts        integer NOT NULL DEFAULT 0,
  -- When the sweep looks at it again, if it isn't finished by then.
  next_attempt_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
  claimed_at      timestamptz,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id)
);
-- An invoice has one send in progress at most.
CREATE UNIQUE INDEX invoice_sends_active_idx ON invoice_sends (organization_id, invoice_id) WHERE status IN ('queued', 'sending');
CREATE INDEX invoice_sends_recent_idx ON invoice_sends (organization_id, requested_at);
CREATE INDEX invoice_sends_due_idx ON invoice_sends (next_attempt_at) WHERE status IN ('queued', 'sending');

-- One for each message, so each email has its own link. Only hashes (SC-X.12).
CREATE TABLE pay_links (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id   bigint NOT NULL REFERENCES organizations (id),
  invoice_id        bigint NOT NULL,
  send_id           bigint NOT NULL,
  token_hash        bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  report_token_hash bytea NOT NULL UNIQUE CHECK (octet_length(report_token_hash) = 32),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, send_id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id),
  FOREIGN KEY (organization_id, send_id) REFERENCES invoice_sends (organization_id, id)
);
CREATE INDEX pay_links_invoice_idx ON pay_links (organization_id, invoice_id);

-- "This invoice is fake", from the link in the email. One per message.
CREATE TABLE abuse_reports (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id bigint NOT NULL REFERENCES organizations (id),
  pay_link_id     bigint NOT NULL,
  reason          text NOT NULL CHECK (reason IN ('fake', 'unwanted', 'other')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, pay_link_id),
  FOREIGN KEY (organization_id, pay_link_id) REFERENCES pay_links (organization_id, id)
);

-- What Duebird asked the provider to collect. An event must match it (SC-PAY-2.2).
CREATE TABLE checkout_sessions (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Sent to the provider as the idempotency key.
  public_id           uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id     bigint NOT NULL REFERENCES organizations (id),
  invoice_id          bigint NOT NULL,
  provider_session_id text UNIQUE,
  amount              bigint NOT NULL CHECK (amount BETWEEN 1 AND 100000000000),
  currency            text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  -- creating: the provider hasn't answered yet. closed: Duebird ended it.
  -- held: its payment waits for a person, so no second one may start.
  status              text NOT NULL DEFAULT 'creating' CHECK (status IN ('creating', 'open', 'completed', 'expired', 'closed', 'held')),
  redirect_url        text,
  expires_at          timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id),
  CHECK (status <> 'open' OR (provider_session_id IS NOT NULL AND redirect_url IS NOT NULL AND expires_at IS NOT NULL))
);
-- At most one checkout that could still take money (SC-PAY-1.3).
CREATE UNIQUE INDEX checkout_sessions_open_idx ON checkout_sessions (organization_id, invoice_id)
  WHERE status IN ('creating', 'open', 'held');

ALTER TABLE payments
  ADD COLUMN checkout_session_id bigint,
  ADD COLUMN provider_payment_id text UNIQUE,
  -- Received, but not counted towards the invoice: a person decides on a refund.
  ADD COLUMN held_reason text,
  ADD FOREIGN KEY (organization_id, checkout_session_id) REFERENCES checkout_sessions (organization_id, id);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['invoice_sends', 'pay_links', 'abuse_reports', 'checkout_sessions'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY organization_isolation ON %I
      USING (organization_id = current_setting(''app.current_org'')::bigint)
      WITH CHECK (organization_id = current_setting(''app.current_org'')::bigint)', name);
  END LOOP;
END $$;

-- Every signed event from the provider, byte for byte (SC-PAY-2.3), and the
-- reason each one counts once (SC-PAY-2.2). It has no single owner: an event can
-- name a session Duebird doesn't know. So the policies name roles instead, and
-- every other role sees nothing (ADR-002).
CREATE TABLE provider_events (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  event_id        text NOT NULL UNIQUE,
  type            text NOT NULL,
  raw_body        bytea NOT NULL,
  signature       text NOT NULL,
  organization_id bigint REFERENCES organizations (id),
  -- Set when a person has to look at it.
  held_reason     text,
  received_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX provider_events_received_idx ON provider_events (received_at);
ALTER TABLE provider_events ENABLE ROW LEVEL SECURITY;
CREATE POLICY payment_handler_adds ON provider_events FOR INSERT TO duebird_payments WITH CHECK (true);
CREATE POLICY payment_handler_reads ON provider_events FOR SELECT TO duebird_payments USING (true);
CREATE POLICY payment_handler_marks ON provider_events FOR UPDATE TO duebird_payments USING (true);
CREATE POLICY reconciliation_reads ON provider_events FOR SELECT TO duebird_recon USING (true);
-- Nobody can delete evidence that is younger than 13 months.
CREATE POLICY reconciliation_purges ON provider_events FOR DELETE TO duebird_recon
  USING (received_at < now() - interval '13 months');

-- One row for each day whose comparison finished, and what it found.
CREATE TABLE reconciliation_runs (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_date    date NOT NULL UNIQUE,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  compared    integer NOT NULL
);
CREATE TABLE reconciliation_findings (
  id                  bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  run_id              bigint NOT NULL REFERENCES reconciliation_runs (id),
  kind                text NOT NULL,
  provider_payment_id text,
  payment_public_id   uuid,
  ours                text,
  theirs              text
);
ALTER TABLE reconciliation_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_findings ENABLE ROW LEVEL SECURITY;
CREATE POLICY reconciliation_only ON reconciliation_runs TO duebird_recon USING (true) WITH CHECK (true);
CREATE POLICY reconciliation_only ON reconciliation_findings TO duebird_recon USING (true) WITH CHECK (true);
-- Instead of BYPASSRLS: every organization's rows, but only of this table and only to read.
CREATE POLICY reconciliation_reads ON payments FOR SELECT TO duebird_recon USING (true);

-- One way to mark an invoice paid (ADR-001, T-MON-20). Grants can't tell one
-- status from another, so this does. The owner and administrators are left out.
CREATE FUNCTION guard_invoice_status() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF current_user = 'duebird_api'
       AND (NEW.status <> 'draft' OR NEW.amount_paid <> 0 OR NEW.amount_credited <> 0 OR NEW.issued_at IS NOT NULL) THEN
      RAISE insufficient_privilege USING MESSAGE = 'permission denied: a new invoice is an unpaid draft';
    END IF;
  ELSIF NEW.status <> OLD.status AND NOT (CASE current_user
      WHEN 'duebird_api' THEN NEW.status = 'void'
      WHEN 'duebird_worker' THEN OLD.status = 'draft' AND NEW.status = 'sent'
      WHEN 'duebird_payments' THEN OLD.status IN ('sent', 'partially_paid') AND NEW.status IN ('partially_paid', 'paid')
      ELSE true END) THEN
    RAISE insufficient_privilege USING MESSAGE = 'permission denied: this role may not set that invoice status';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER guard_invoice_status BEFORE INSERT OR UPDATE ON invoices
  FOR EACH ROW EXECUTE FUNCTION guard_invoice_status();

-- Lookups from before the organization is known (ADR-002): one hash or ID in,
-- and only the organization out.
CREATE FUNCTION resolve_pay_link(hash bytea) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT l.organization_id FROM public.pay_links l WHERE l.token_hash = hash $$;
CREATE FUNCTION resolve_report_link(hash bytea) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT l.organization_id FROM public.pay_links l WHERE l.report_token_hash = hash $$;
CREATE FUNCTION resolve_checkout_session(provider_id text) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT s.organization_id FROM public.checkout_sessions s WHERE s.provider_session_id = provider_id $$;
CREATE FUNCTION resolve_invoice_send(send uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT s.organization_id FROM public.invoice_sends s WHERE s.public_id = send $$;

-- Sends whose job was lost, whose retry is due, or whose worker died. Pushes
-- each one's next look back, so a busy queue isn't filled with copies.
CREATE FUNCTION take_due_invoice_sends(at_most integer) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    UPDATE public.invoice_sends SET next_attempt_at = now() + interval '10 minutes'
     WHERE id IN (SELECT s.id FROM public.invoice_sends s
                   WHERE s.status IN ('queued', 'sending') AND s.next_attempt_at <= now()
                   ORDER BY s.next_attempt_at LIMIT at_most FOR UPDATE SKIP LOCKED)
    RETURNING public_id $$;

-- For the watchdog in the API: when reconciliation last finished or, before its
-- first time, when this migration ran.
CREATE FUNCTION last_reconciliation() RETURNS timestamptz
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT coalesce((SELECT max(r.finished_at) FROM public.reconciliation_runs r),
                        (SELECT m.applied_at FROM public.schema_migrations m WHERE m.name = '005_sending_and_payments.sql')) $$;

REVOKE ALL ON FUNCTION resolve_pay_link(bytea), resolve_report_link(bytea), resolve_checkout_session(text),
  resolve_invoice_send(uuid), take_due_invoice_sends(integer), last_reconciliation(), guard_invoice_status() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_pay_link(bytea), resolve_report_link(bytea), last_reconciliation() TO duebird_api;
GRANT EXECUTE ON FUNCTION resolve_checkout_session(text) TO duebird_payments;
GRANT EXECUTE ON FUNCTION resolve_invoice_send(uuid), take_due_invoice_sends(integer) TO duebird_worker;

GRANT SELECT ON invoice_sends, pay_links, checkout_sessions TO duebird_api;
GRANT INSERT (organization_id, invoice_id, requested_by, recipient) ON invoice_sends TO duebird_api;
GRANT UPDATE (recipient) ON invoice_sends TO duebird_api;
GRANT INSERT ON abuse_reports TO duebird_api;
GRANT INSERT (organization_id, invoice_id, amount, currency) ON checkout_sessions TO duebird_api;
GRANT UPDATE (provider_session_id, redirect_url, expires_at, status, updated_at) ON checkout_sessions TO duebird_api;

GRANT SELECT (id, name) ON organizations TO duebird_worker;
GRANT SELECT (id, organization_id, number, status, issued_at, currency, total, amount_paid, amount_credited, due_date) ON invoices TO duebird_worker;
GRANT UPDATE (status, issued_at, updated_at) ON invoices TO duebird_worker;
GRANT SELECT ON invoice_sends TO duebird_worker;
GRANT UPDATE (status, uncertain, attempts, next_attempt_at, claimed_at, finished_at) ON invoice_sends TO duebird_worker;
GRANT SELECT, DELETE ON pay_links TO duebird_worker;
GRANT INSERT (organization_id, invoice_id, send_id, token_hash, report_token_hash) ON pay_links TO duebird_worker;

GRANT SELECT, INSERT ON provider_events TO duebird_payments;
GRANT UPDATE (organization_id, held_reason) ON provider_events TO duebird_payments;
GRANT SELECT (id, organization_id, status, total, amount_paid, amount_credited, currency) ON invoices TO duebird_payments;
GRANT UPDATE (status, amount_paid, updated_at) ON invoices TO duebird_payments;
GRANT SELECT ON checkout_sessions, payments TO duebird_payments;
GRANT UPDATE (status, updated_at) ON checkout_sessions TO duebird_payments;
GRANT INSERT (organization_id, invoice_id, checkout_session_id, provider_payment_id, amount, currency, status, held_reason)
  ON payments TO duebird_payments;
GRANT UPDATE (status, held_reason) ON payments TO duebird_payments;

GRANT SELECT (public_id, provider_payment_id, amount, currency, status, created_at) ON payments TO duebird_recon;
GRANT SELECT, DELETE ON provider_events TO duebird_recon;
GRANT SELECT, INSERT ON reconciliation_runs, reconciliation_findings TO duebird_recon;
