-- Attachments (ATT-1), outbound webhooks (WHK-1) and reminders (REM-1, REM-2). Runs as
-- duebird_migrator.
--
--   duebird_api     adds and removes attachments, registers endpoints, sets the reminder
--                   schedule and asks for reminders
--   duebird_worker  delivers both. It can't add a reminder or an event itself: the
--                   schedule and the triggers below do, as the tables' owner
--
-- As before, each tenant table's policy fails when no organization is set. Functions
-- that run as the owner, whom the policies don't bind, name it in every statement.

-- --- Attachments ---

-- The file is receipts/{organizations.public_id}/{file_id} in the file store (ADR-011).
-- file_id is random, and no answer of the API names it: a file is only ever reached
-- through this row (SC-ATT-1.2, SC-ATT-1.3).
CREATE TABLE attachments (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  invoice_id      bigint NOT NULL,
  file_id         uuid NOT NULL UNIQUE,
  -- For display only, and cleaned.
  file_name       text NOT NULL CHECK (char_length(file_name) BETWEEN 1 AND 200),
  -- What the bytes are, not what the upload said they are.
  content_type    text NOT NULL CHECK (content_type IN ('image/jpeg', 'image/png', 'application/pdf')),
  size            integer NOT NULL CHECK (size BETWEEN 1 AND 10485760),
  uploaded_by     bigint NOT NULL REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  -- Set before the file is deleted, and the row goes after it. So nobody can open one
  -- that is half gone, and a deletion that was cut short can be asked for again.
  deleted_at      timestamptz,
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id)
);
CREATE INDEX attachments_invoice_idx ON attachments (organization_id, invoice_id);

-- --- Webhooks ---

CREATE TABLE webhook_endpoints (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id            uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id      bigint NOT NULL REFERENCES organizations (id),
  url                  text NOT NULL CHECK (url LIKE 'https://%' AND char_length(url) <= 2000),
  events               text[] NOT NULL CHECK (cardinality(events) >= 1
    AND events <@ ARRAY['invoice.sent', 'invoice.paid', 'invoice.voided', 'payment.refunded', 'credit_note.issued']),
  -- The signing secret is made from this and a key that isn't in the database, so a copy
  -- of the database can't sign anything.
  secret_salt          bytea NOT NULL CHECK (octet_length(secret_salt) = 32),
  -- paused: too many deliveries in a row failed (SC-X.18).
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'deleted')),
  consecutive_failures integer NOT NULL DEFAULT 0,
  created_by           bigint NOT NULL REFERENCES users (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

-- One event for one endpoint. Its public_id is the event's ID, the same on every attempt.
CREATE TABLE webhook_deliveries (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  endpoint_id     bigint NOT NULL,
  event_type      text NOT NULL,
  data            jsonb NOT NULL,
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sending', 'delivered', 'failed', 'cancelled')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  -- When a sweep last handed it to the queue. Empty when no job has it.
  taken_at        timestamptz,
  claimed_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  -- One of our own words, or the status code. Nothing that an endpoint wrote fits in
  -- here, and there is no other place for it (SC-WHK-1.3).
  last_error      text CHECK (last_error ~ '^[a-z_]{1,30}(_[0-9]{3})?$'),
  FOREIGN KEY (organization_id, endpoint_id) REFERENCES webhook_endpoints (organization_id, id)
);
CREATE INDEX webhook_deliveries_open_idx ON webhook_deliveries (organization_id, next_attempt_at) WHERE status IN ('pending', 'sending');
CREATE INDEX webhook_deliveries_endpoint_idx ON webhook_deliveries (organization_id, endpoint_id);

-- --- Reminders ---

CREATE TABLE reminder_settings (
  organization_id bigint PRIMARY KEY REFERENCES organizations (id),
  enabled         boolean NOT NULL,
  days_after_due  integer[] NOT NULL CHECK (cardinality(days_after_due) <= 5 AND 1 <= ALL (days_after_due) AND 90 >= ALL (days_after_due)),
  channels        text[] NOT NULL CHECK (channels <@ ARRAY['email', 'sms']),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- One reminder of one invoice: asked for by a person, or due by the schedule.
CREATE TABLE reminders (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  invoice_id      bigint NOT NULL,
  requested_by    bigint REFERENCES users (id),
  days_after_due  integer,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  -- Two schedulers at once still make one (T-WRK-02).
  UNIQUE (organization_id, invoice_id, days_after_due),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id),
  CHECK (num_nonnulls(requested_by, days_after_due) = 1)
);

-- One message to one person. The job names it, and everything the worker does comes
-- from here (SC-X.14).
CREATE TABLE reminder_messages (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- Sent to the SMS provider as the idempotency key.
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  reminder_id     bigint NOT NULL,
  channel         text NOT NULL CHECK (channel IN ('email', 'sms')),
  -- As it was when the reminder was authorized. Emptied when the customer is deleted
  -- (SC-CUS-1.2).
  recipient       text,
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'cancelled')),
  -- As for invoice_sends: it may or may not have gone out.
  uncertain       boolean NOT NULL DEFAULT false,
  error           text CHECK (error IN ('refused', 'sms_limit')),
  attempts        integer NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now() + interval '1 minute',
  claimed_at      timestamptz,
  requested_at    timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  UNIQUE (organization_id, id),
  -- Each person gets one message.
  UNIQUE (organization_id, reminder_id, channel, recipient),
  FOREIGN KEY (organization_id, reminder_id) REFERENCES reminders (organization_id, id)
);
CREATE INDEX reminder_messages_recent_idx ON reminder_messages (organization_id, requested_at);
CREATE INDEX reminder_messages_due_idx ON reminder_messages (next_attempt_at) WHERE status IN ('queued', 'sending');

-- Each reminder has a pay link of its own, like each invoice email (ADR-004). A text
-- message has no room for a second link, so it holds no report link.
ALTER TABLE pay_links
  ALTER COLUMN send_id DROP NOT NULL,
  ALTER COLUMN report_token_hash DROP NOT NULL,
  ADD COLUMN reminder_message_id bigint,
  ADD UNIQUE (organization_id, reminder_message_id),
  ADD FOREIGN KEY (organization_id, reminder_message_id) REFERENCES reminder_messages (organization_id, id),
  ADD CHECK (num_nonnulls(send_id, reminder_message_id) = 1),
  ADD CHECK (report_token_hash IS NOT NULL OR reminder_message_id IS NOT NULL);

DO $$
DECLARE name text;
BEGIN
  FOREACH name IN ARRAY ARRAY['attachments', 'webhook_endpoints', 'webhook_deliveries', 'reminder_settings', 'reminders', 'reminder_messages'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', name);
    EXECUTE format('CREATE POLICY organization_isolation ON %I
      USING (organization_id = current_setting(''app.current_org'')::bigint)
      WITH CHECK (organization_id = current_setting(''app.current_org'')::bigint)', name);
  END LOOP;
END $$;

-- --- Events ---

-- An event is recorded in the transaction that makes it true, whoever makes it: the API,
-- a worker or the payment event handler. None of them needs a right on these tables, and
-- the code that moves money doesn't change. Only IDs, the invoice's number and amounts:
-- nothing about the customer, and no text that anyone typed.
CREATE FUNCTION add_webhook_deliveries(org bigint, event text, event_data jsonb) RETURNS void
  LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp
  AS $$
    INSERT INTO public.webhook_deliveries (organization_id, endpoint_id, event_type, data)
    SELECT org, e.id, event, event_data FROM public.webhook_endpoints e
     WHERE e.organization_id = org AND e.status = 'active' AND event = ANY (e.events) $$;

CREATE FUNCTION announce_invoice() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM public.add_webhook_deliveries(NEW.organization_id,
    CASE NEW.status WHEN 'sent' THEN 'invoice.sent' WHEN 'paid' THEN 'invoice.paid' ELSE 'invoice.voided' END,
    jsonb_build_object('invoiceId', NEW.public_id, 'number', NEW.number, 'status', NEW.status, 'currency', NEW.currency,
      'total', NEW.total, 'amountPaid', NEW.amount_paid, 'amountCredited', NEW.amount_credited));
  RETURN NULL;
END $$;
CREATE TRIGGER announce_invoice AFTER UPDATE OF status ON invoices FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.status IN ('sent', 'paid', 'void')) EXECUTE FUNCTION announce_invoice();

CREATE FUNCTION announce_refund() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM public.add_webhook_deliveries(NEW.organization_id, 'payment.refunded',
    jsonb_build_object('refundId', NEW.public_id, 'paymentId', p.public_id, 'invoiceId', i.public_id, 'currency', p.currency, 'amount', NEW.amount))
    FROM public.payments p JOIN public.invoices i ON i.organization_id = p.organization_id AND i.id = p.invoice_id
   WHERE p.organization_id = NEW.organization_id AND p.id = NEW.payment_id;
  RETURN NULL;
END $$;
CREATE TRIGGER announce_refund AFTER UPDATE OF status ON refunds FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status AND NEW.status = 'succeeded') EXECUTE FUNCTION announce_refund();

CREATE FUNCTION announce_credit_note() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM public.add_webhook_deliveries(NEW.organization_id, 'credit_note.issued',
    jsonb_build_object('creditNoteId', NEW.public_id, 'invoiceId', i.public_id, 'currency', i.currency, 'amount', NEW.amount))
    FROM public.invoices i WHERE i.organization_id = NEW.organization_id AND i.id = NEW.invoice_id;
  RETURN NULL;
END $$;
CREATE TRIGGER announce_credit_note AFTER INSERT ON credit_notes FOR EACH ROW EXECUTE FUNCTION announce_credit_note();

CREATE FUNCTION resolve_webhook_delivery(delivery uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT d.organization_id FROM public.webhook_deliveries d WHERE d.public_id = delivery $$;

-- Like take_due_refunds in 007: new deliveries are due at once, and this is how they
-- start. An organization never has more than 10 in the queue, so its slow or dead
-- endpoints can't keep the worker from everyone else (T-WRK-09).
CREATE FUNCTION take_due_webhook_deliveries(at_most integer) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    UPDATE public.webhook_deliveries d SET next_attempt_at = now() + interval '10 minutes', taken_at = now()
     WHERE d.status IN ('pending', 'sending') AND d.next_attempt_at <= now() -- again, for a sweep that had to wait for another
       AND d.id IN (
         SELECT due.id FROM (
           SELECT w.id, w.organization_id, w.next_attempt_at, row_number() OVER (PARTITION BY w.organization_id ORDER BY w.next_attempt_at, w.id) AS place
             FROM public.webhook_deliveries w WHERE w.status IN ('pending', 'sending') AND w.next_attempt_at <= now()) due
          WHERE due.place <= 10 - (
            SELECT count(*) FROM public.webhook_deliveries busy
             WHERE busy.organization_id = due.organization_id AND busy.status IN ('pending', 'sending') AND busy.taken_at > now() - interval '10 minutes')
          ORDER BY due.next_attempt_at, due.id LIMIT at_most)
    RETURNING d.public_id $$;

-- --- The reminder schedule ---

-- Which step of its organization's schedule an invoice has reached and not been reminded
-- of, or null. A step counts for 3 days, so a scheduler that was down makes up for it,
-- and turning reminders on doesn't write to everyone who was ever late. Nothing once the
-- invoice is paid, void or credited in full. Days are UTC.
CREATE FUNCTION due_reminder_step(org bigint, invoice bigint) RETURNS integer
  LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT max(step.days) FROM public.invoices i
      JOIN public.reminder_settings s ON s.organization_id = org AND s.enabled
      CROSS JOIN LATERAL unnest(s.days_after_due) AS step (days)
     WHERE i.organization_id = org AND i.id = invoice AND i.status IN ('sent', 'partially_paid') AND i.total > i.amount_paid + i.amount_credited
       AND (now() AT TIME ZONE 'UTC')::date - i.due_date - step.days BETWEEN 0 AND 2
       AND NOT EXISTS (SELECT 1 FROM public.reminders r
                        WHERE r.organization_id = org AND r.invoice_id = i.id AND r.days_after_due >= step.days) $$;

CREATE FUNCTION find_due_reminders(at_most integer) RETURNS TABLE (organization_id bigint, invoice_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT i.organization_id, i.public_id FROM public.invoices i
      JOIN public.reminder_settings s ON s.organization_id = i.organization_id AND s.enabled
     WHERE i.status IN ('sent', 'partially_paid') AND i.due_date BETWEEN (now() AT TIME ZONE 'UTC')::date - 92 AND (now() AT TIME ZONE 'UTC')::date - 1
       AND public.due_reminder_step(i.organization_id, i.id) IS NOT NULL
     ORDER BY i.due_date, i.id LIMIT at_most $$;

-- Records the reminder that an invoice is due for, to its customer only, and returns the
-- messages. The worker names an invoice and decides nothing else. Text messages count
-- towards the organization's 200 in 24 hours (SC-REM-2.2): one too many is recorded as
-- failed, and doesn't count itself. Locks in the usual order: customer, invoice,
-- organization.
CREATE FUNCTION plan_reminder(target uuid) RETURNS TABLE (message_id uuid, message_status text, sms_today integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
DECLARE
  org bigint := current_setting('app.current_org')::bigint;
  invoice public.invoices;
  customer public.customers;
  step integer;
  reminder bigint;
  wanted text;
  address text;
  used integer;
BEGIN
  SELECT c.* INTO customer FROM public.customers c WHERE c.organization_id = org AND c.id = (
    SELECT i.customer_id FROM public.invoices i WHERE i.organization_id = org AND i.public_id = target) FOR KEY SHARE;
  SELECT i.* INTO invoice FROM public.invoices i WHERE i.organization_id = org AND i.public_id = target FOR UPDATE;
  PERFORM 1 FROM public.organizations o WHERE o.id = org FOR NO KEY UPDATE;
  step := public.due_reminder_step(org, invoice.id);
  IF step IS NULL THEN RETURN; END IF;
  -- Also when there is nobody to write to: this step is then done.
  INSERT INTO public.reminders (organization_id, invoice_id, days_after_due) VALUES (org, invoice.id, step)
    ON CONFLICT DO NOTHING RETURNING id INTO reminder;
  IF reminder IS NULL THEN RETURN; END IF;
  FOR wanted IN SELECT DISTINCT unnest(s.channels) FROM public.reminder_settings s WHERE s.organization_id = org LOOP
    address := CASE wanted WHEN 'sms' THEN customer.phone ELSE customer.email END;
    CONTINUE WHEN address IS NULL;
    SELECT count(*) INTO used FROM public.reminder_messages m
     WHERE m.organization_id = org AND m.channel = 'sms' AND m.error IS DISTINCT FROM 'sms_limit' AND m.requested_at > now() - interval '24 hours';
    INSERT INTO public.reminder_messages AS m (organization_id, reminder_id, channel, recipient, status, error, finished_at)
      SELECT org, reminder, wanted, address, CASE WHEN full_up THEN 'failed' ELSE 'queued' END,
             CASE WHEN full_up THEN 'sms_limit' END, CASE WHEN full_up THEN now() END
        FROM (SELECT wanted = 'sms' AND used >= 200 AS full_up) AS limits
      RETURNING m.public_id, m.status INTO message_id, message_status;
    -- How many text messages there are now. Empty for an email.
    sms_today := CASE WHEN wanted = 'sms' THEN used + (message_status = 'queued')::integer END;
    RETURN NEXT;
  END LOOP;
END $$;

CREATE FUNCTION resolve_reminder_message(message uuid) RETURNS bigint
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$ SELECT m.organization_id FROM public.reminder_messages m WHERE m.public_id = message $$;

-- Like take_due_invoice_sends in 005.
CREATE FUNCTION take_due_reminder_messages(at_most integer) RETURNS SETOF uuid
  LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
  AS $$
    UPDATE public.reminder_messages SET next_attempt_at = now() + interval '10 minutes'
     WHERE id IN (SELECT m.id FROM public.reminder_messages m
                   WHERE m.status IN ('queued', 'sending') AND m.next_attempt_at <= now()
                   ORDER BY m.next_attempt_at LIMIT at_most FOR UPDATE SKIP LOCKED)
    RETURNING public_id $$;

-- --- Rights ---

REVOKE ALL ON FUNCTION add_webhook_deliveries(bigint, text, jsonb), announce_invoice(), announce_refund(), announce_credit_note(),
  resolve_webhook_delivery(uuid), take_due_webhook_deliveries(integer), due_reminder_step(bigint, bigint), find_due_reminders(integer),
  plan_reminder(uuid), resolve_reminder_message(uuid), take_due_reminder_messages(integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION resolve_webhook_delivery(uuid), take_due_webhook_deliveries(integer), find_due_reminders(integer), plan_reminder(uuid),
  resolve_reminder_message(uuid), take_due_reminder_messages(integer) TO duebird_worker;

GRANT SELECT, DELETE ON attachments TO duebird_api;
GRANT INSERT (organization_id, invoice_id, file_id, file_name, content_type, size, uploaded_by) ON attachments TO duebird_api;
GRANT UPDATE (deleted_at) ON attachments TO duebird_api;

-- The API makes the salt and never reads it back.
GRANT SELECT (id, public_id, organization_id, url, events, status, created_at) ON webhook_endpoints TO duebird_api;
GRANT INSERT (organization_id, url, events, secret_salt, created_by) ON webhook_endpoints TO duebird_api;
GRANT UPDATE (status) ON webhook_endpoints TO duebird_api;

GRANT SELECT, INSERT (organization_id, enabled, days_after_due, channels) ON reminder_settings TO duebird_api;
GRANT UPDATE (enabled, days_after_due, channels, updated_at) ON reminder_settings TO duebird_api;
GRANT SELECT ON reminders, reminder_messages TO duebird_api;
GRANT INSERT (organization_id, invoice_id, requested_by) ON reminders TO duebird_api;
GRANT INSERT (organization_id, reminder_id, channel, recipient) ON reminder_messages TO duebird_api;
GRANT UPDATE (recipient) ON reminder_messages TO duebird_api;

GRANT SELECT (id, public_id, organization_id, url, secret_salt, status, consecutive_failures) ON webhook_endpoints TO duebird_worker;
GRANT UPDATE (status, consecutive_failures) ON webhook_endpoints TO duebird_worker;
GRANT SELECT ON webhook_deliveries, reminders, reminder_messages TO duebird_worker;
GRANT UPDATE (status, attempts, next_attempt_at, taken_at, claimed_at, finished_at, last_error) ON webhook_deliveries TO duebird_worker;
GRANT UPDATE (status, uncertain, error, attempts, next_attempt_at, claimed_at, finished_at) ON reminder_messages TO duebird_worker;
GRANT INSERT (reminder_message_id) ON pay_links TO duebird_worker;
