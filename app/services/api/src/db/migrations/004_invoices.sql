-- Invoices, their line items, and just enough of payments for the void guard
-- (INV-1, INV-3 to INV-5). Runs as duebird_migrator. Amounts are whole minor
-- units, with the bounds of the contract. References between tenant tables
-- include the organization, so a row can't point into another one.

-- Numbers count up within each organization.
ALTER TABLE organizations ADD COLUMN last_invoice_number bigint NOT NULL DEFAULT 0;
GRANT UPDATE (last_invoice_number) ON organizations TO duebird_api;

CREATE TABLE invoices (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  number          text NOT NULL,
  -- Empty once the customer is deleted.
  customer_id     bigint,
  -- What the law requires an issued invoice to keep after that, and all that
  -- is kept (SC-CUS-1.2).
  customer_name   text,
  customer_tax_id text,
  status          text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent', 'partially_paid', 'paid', 'void')),
  -- When it was first sent. A voided invoice may or may not have been.
  issued_at       timestamptz,
  currency        text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  subtotal        bigint NOT NULL CHECK (subtotal BETWEEN 0 AND 100000000000),
  tax             bigint NOT NULL CHECK (tax BETWEEN 0 AND 100000000000),
  total           bigint NOT NULL CHECK (total BETWEEN 0 AND 100000000000),
  amount_paid     bigint NOT NULL DEFAULT 0 CHECK (amount_paid BETWEEN 0 AND 100000000000),
  amount_credited bigint NOT NULL DEFAULT 0 CHECK (amount_credited BETWEEN 0 AND 100000000000),
  due_date        date NOT NULL,
  notes           text,
  created_by      bigint NOT NULL REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id),
  UNIQUE (organization_id, number),
  FOREIGN KEY (organization_id, customer_id) REFERENCES customers (organization_id, id) ON DELETE SET NULL (customer_id),
  CHECK (total = subtotal + tax),
  CHECK (status IN ('draft', 'void') OR issued_at IS NOT NULL),
  CHECK (issued_at IS NOT NULL OR (customer_name IS NULL AND customer_tax_id IS NULL))
);
CREATE INDEX invoices_customer_idx ON invoices (organization_id, customer_id);
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON invoices
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

CREATE TABLE invoice_line_items (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id bigint NOT NULL REFERENCES organizations (id),
  invoice_id      bigint NOT NULL,
  position        integer NOT NULL,
  description     text NOT NULL,
  quantity        bigint NOT NULL CHECK (quantity BETWEEN 1 AND 1000000),
  unit_amount     bigint NOT NULL CHECK (unit_amount BETWEEN 0 AND 100000000000),
  UNIQUE (organization_id, invoice_id, position),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id)
);
ALTER TABLE invoice_line_items ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON invoice_line_items
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- Sprint 3 adds the rest of the payment lifecycle, and the right to write here.
CREATE TABLE payments (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  invoice_id      bigint NOT NULL,
  amount          bigint NOT NULL CHECK (amount BETWEEN 0 AND 100000000000),
  currency        text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  status          text NOT NULL CHECK (status IN ('pending', 'succeeded', 'failed', 'refunded', 'partially_refunded')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, invoice_id) REFERENCES invoices (organization_id, id)
);
CREATE INDEX payments_invoice_idx ON payments (organization_id, invoice_id);
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON payments
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- Not amount_paid or amount_credited: nothing in the API sets those yet (T-MON-20).
GRANT SELECT, INSERT ON invoices TO duebird_api;
GRANT UPDATE (customer_id, customer_name, customer_tax_id, status, subtotal, tax, total, due_date, notes, updated_at)
  ON invoices TO duebird_api;
GRANT SELECT, INSERT, DELETE ON invoice_line_items TO duebird_api;
GRANT SELECT ON payments TO duebird_api;
