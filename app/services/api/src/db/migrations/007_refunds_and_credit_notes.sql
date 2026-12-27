-- Refunds (RFD-1), credit notes (CRN-1) and idempotency keys. Runs as
-- duebird_migrator.
--
--   duebird_api    asks for a refund and issues credit notes, through the two
--                  functions below only: it can't write either table itself
--   duebird_recon  carries refunds out (worker-money), and settles them through
--                  a function too
--
-- As before, each tenant table's policy fails when no organization is set. The
-- functions run as the table owner, whom the policies don't bind, so each one
-- names the organization in every statement.

ALTER TABLE payments ADD UNIQUE (organization_id, id);

-- A refund that a person asked for and the API authorized (SC-X.14). The job only
-- names the row; everything worker-money does comes from here.
CREATE TABLE refunds (
  id                 bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Sent to the provider as the idempotency key (ADR-004).
  public_id          uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id    bigint NOT NULL REFERENCES organizations (id),
  payment_id         bigint NOT NULL,
  amount             bigint NOT NULL CHECK (amount BETWEEN 1 AND 100000000000),
  reason             text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  requested_by       bigint NOT NULL REFERENCES users (id),
  -- Asked for with an API token, so without MFA (SC-RFD-1.4).
  via_api_token      boolean NOT NULL,
  -- pending: the provider hasn't confirmed it, and money may or may not have moved.
  status             text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'succeeded', 'failed')),
  provider_refund_id text UNIQUE,
  attempts           integer NOT NULL DEFAULT 0,
  next_attempt_at    timestamptz NOT NULL DEFAULT now(),
  requested_at       timestamptz NOT NULL DEFAULT now(),
  finished_at        timestamptz,
  FOREIGN KEY (organization_id, payment_id) REFERENCES payments (organization_id, id),
  CHECK ((status = 'pending') = (finished_at IS NULL)),
  CHECK (status <> 'succeeded' OR provider_refund_id IS NOT NULL)
);
CREATE INDEX refunds_payment_idx ON refunds (organization_id, payment_id);
CREATE INDEX refunds_recent_idx ON refunds (organization_id, requested_at);
CREATE INDEX refunds_due_idx ON refunds (next_attempt_at) WHERE status = 'pending';

CREATE TABLE credit_notes (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  invoice_id      bigint NOT NULL,
  amount          bigint NOT NULL CHECK (amount BETWEEN 1 AND 100000000000),
  -- The part that wasn't owed any more, and went to the customer's balance.
  customer_credit bigint NOT NULL CHECK (customer_credit BETWEEN 0 AND amount),
  reason          text NOT NULL CHECK (char_length(reason) BETWEEN 3 AND 500),
  created_by      bigint NOT NULL REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id)
);
CREATE INDEX credit_notes_invoice_idx ON credit_notes (organization_id, invoice_id);
CREATE INDEX credit_notes_recent_idx ON credit_notes (organization_id, created_at);

-- What a request with an Idempotency-Key asked for, and its first answer
-- (SC-RFD-1.3, SC-CRN-1.2). Rows are kept: a key that was forgotten could move
-- money a second time.
CREATE TABLE idempotency_keys (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id bigint NOT NULL REFERENCES organizations (id),
  key             text NOT NULL CHECK (char_length(key) BETWEEN 16 AND 64),
  fingerprint     bytea NOT NULL CHECK (octet_length(fingerprint) = 32),
  -- Set in the transaction that adds the row, so nobody else ever sees it empty.
  answer          jsonb,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, key)
);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['refunds', 'credit_notes', 'idempotency_keys'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY organization_isolation ON %I
      USING (organization_id = current_setting(''app.current_org'')::bigint)
      WITH CHECK (organization_id = current_setting(''app.current_org'')::bigint)', name);
  END LOOP;
END $$;
-- A first answer is final.
CREATE POLICY answered_once ON idempotency_keys AS RESTRICTIVE FOR UPDATE USING (answer IS NULL) WITH CHECK (answer IS NOT NULL);
-- As for payments: every organization's rows, only to read.
CREATE POLICY reconciliation_reads ON refunds FOR SELECT TO duebird_recon USING (true);

-- No code can credit more than the total (SC-CRN-1.1).
ALTER TABLE invoices ADD CONSTRAINT invoices_credited_within_total CHECK (amount_credited <= total);

-- As in 006, and now also: what is credited changes in issue_credit_note only,
-- which runs as the owner.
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
  IF NEW.amount_credited <> OLD.amount_credited AND current_user IN ('duebird_api', 'duebird_worker', 'duebird_payments', 'duebird_recon') THEN
    RAISE insufficient_privilege USING MESSAGE = 'permission denied: only a credit note changes what is credited';
  END IF;
  RETURN NEW;
END $$;

-- Records a refund, if the payment has that much left. The lock on the payment
-- makes requests at the same moment take turns, and each one then counts the
-- refunds before it, because every statement here sees what was committed before
-- it began (SC-RFD-1.1). A refund that failed gave nothing back.
CREATE FUNCTION request_refund(target uuid, refund_amount bigint, refund_reason text, requester bigint, by_token boolean)
  RETURNS TABLE (outcome text, refund_id uuid, refund_time timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  org bigint := current_setting('app.current_org')::bigint;
  payment public.payments;
  taken numeric;
BEGIN
  SELECT p.* INTO payment FROM public.payments p WHERE p.organization_id = org AND p.public_id = target FOR UPDATE;
  IF NOT FOUND THEN
    outcome := 'not_found';
  ELSIF payment.provider_payment_id IS NULL OR payment.status NOT IN ('succeeded', 'partially_refunded', 'refunded') THEN
    outcome := 'not_refundable';
  ELSE
    SELECT coalesce(sum(r.amount), 0) INTO taken FROM public.refunds r
     WHERE r.organization_id = org AND r.payment_id = payment.id AND r.status <> 'failed';
    IF refund_amount > payment.amount - taken THEN
      outcome := 'too_much';
    ELSE
      INSERT INTO public.refunds AS r (organization_id, payment_id, amount, reason, requested_by, via_api_token)
        VALUES (org, payment.id, refund_amount, refund_reason, requester, by_token)
        RETURNING r.public_id, r.requested_at INTO refund_id, refund_time;
      outcome := 'requested';
    END IF;
  END IF;
  RETURN NEXT;
END $$;

-- What the provider did with a refund, and the payment's new state, together.
-- Only a pending refund can be settled, so it's settled once. False if it was
-- already, or isn't there.
CREATE FUNCTION settle_refund(target uuid, result text, provider_id text) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  org bigint := current_setting('app.current_org')::bigint;
  payment public.payments;
  given_back numeric;
BEGIN
  -- The payment first, as in request_refund.
  SELECT p.* INTO payment FROM public.payments p WHERE p.organization_id = org AND p.id = (
    SELECT r.payment_id FROM public.refunds r WHERE r.organization_id = org AND r.public_id = target) FOR UPDATE;
  UPDATE public.refunds r SET status = result, provider_refund_id = provider_id, finished_at = now()
   WHERE r.organization_id = org AND r.public_id = target AND r.status = 'pending';
  IF NOT FOUND THEN RETURN false; END IF;
  IF result = 'succeeded' THEN
    SELECT sum(r.amount) INTO given_back FROM public.refunds r
     WHERE r.organization_id = org AND r.payment_id = payment.id AND r.status = 'succeeded';
    UPDATE public.payments p SET status = CASE WHEN given_back >= p.amount THEN 'refunded' ELSE 'partially_refunded' END
     WHERE p.organization_id = org AND p.id = payment.id;
  END IF;
  RETURN true;
END $$;

-- Issues a credit note and applies it, or does nothing (SC-CRN-1.1). It lowers
-- what is still owed. Whatever is left of it becomes the customer's credit, which
-- on a paid invoice is all of it. The invoice's status stays: only the payment
-- event handler marks an invoice paid (ADR-001). Refunds of the same invoice
-- aren't compared: that's RA-004, accepted in security/risk-register.md.
CREATE FUNCTION issue_credit_note(target uuid, credit_amount bigint, credit_reason text, issuer bigint)
  RETURNS TABLE (outcome text, note_id uuid, note_time timestamptz)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  org bigint := current_setting('app.current_org')::bigint;
  invoice public.invoices;
  surplus bigint;
BEGIN
  SELECT i.* INTO invoice FROM public.invoices i WHERE i.organization_id = org AND i.public_id = target FOR UPDATE;
  IF NOT FOUND THEN
    outcome := 'not_found';
  ELSIF invoice.status NOT IN ('sent', 'partially_paid', 'paid') THEN
    outcome := 'not_creditable';
  ELSIF credit_amount > invoice.total - invoice.amount_credited THEN
    outcome := 'too_much';
  ELSE
    surplus := greatest(0, credit_amount - greatest(0, invoice.total - invoice.amount_paid - invoice.amount_credited));
    IF surplus > 0 AND invoice.customer_id IS NULL THEN
      outcome := 'customer_deleted';
      RETURN NEXT;
      RETURN;
    END IF;
    IF surplus > 0 THEN
      UPDATE public.customers c SET credit_balance = c.credit_balance + surplus, updated_at = now()
       WHERE c.organization_id = org AND c.id = invoice.customer_id AND c.credit_balance + surplus <= 100000000000;
      IF NOT FOUND THEN
        outcome := 'balance_full';
        RETURN NEXT;
        RETURN;
      END IF;
    END IF;
    UPDATE public.invoices i SET amount_credited = i.amount_credited + credit_amount, updated_at = now()
     WHERE i.organization_id = org AND i.id = invoice.id;
    INSERT INTO public.credit_notes AS n (organization_id, invoice_id, amount, customer_credit, reason, created_by)
      VALUES (org, invoice.id, credit_amount, surplus, credit_reason, issuer)
      RETURNING n.public_id, n.created_at INTO note_id, note_time;
    outcome := 'issued';
  END IF;
  RETURN NEXT;
END $$;

CREATE FUNCTION resolve_refund(refund uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT r.organization_id FROM public.refunds r WHERE r.public_id = refund $$;

-- Like take_due_invoice_sends in 005. New refunds are due at once: the API may not
-- add to the money queue, so this is also how a refund starts (SC-X.18).
CREATE FUNCTION take_due_refunds(at_most integer) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    UPDATE public.refunds SET next_attempt_at = now() + interval '10 minutes'
     WHERE id IN (SELECT r.id FROM public.refunds r WHERE r.status = 'pending' AND r.next_attempt_at <= now()
                   ORDER BY r.next_attempt_at LIMIT at_most FOR UPDATE SKIP LOCKED)
    RETURNING public_id $$;

REVOKE ALL ON FUNCTION request_refund(uuid, bigint, text, bigint, boolean), settle_refund(uuid, text, text),
  issue_credit_note(uuid, bigint, text, bigint), resolve_refund(uuid), take_due_refunds(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION request_refund(uuid, bigint, text, bigint, boolean), issue_credit_note(uuid, bigint, text, bigint) TO duebird_api;
GRANT EXECUTE ON FUNCTION settle_refund(uuid, text, text), resolve_refund(uuid), take_due_refunds(integer) TO duebird_recon;

GRANT SELECT ON refunds, credit_notes, idempotency_keys TO duebird_api;
GRANT INSERT (organization_id, key, fingerprint) ON idempotency_keys TO duebird_api;
GRANT UPDATE (answer) ON idempotency_keys TO duebird_api;

-- Not the reason or who asked: the provider doesn't need them.
GRANT SELECT (id, public_id, organization_id, payment_id, amount, status, attempts) ON refunds TO duebird_recon;
GRANT UPDATE (attempts, next_attempt_at) ON refunds TO duebird_recon;
GRANT SELECT (id, organization_id) ON payments TO duebird_recon;
