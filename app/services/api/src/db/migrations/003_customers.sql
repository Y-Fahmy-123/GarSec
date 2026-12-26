-- The people and businesses an organization bills (CUS-1). Runs as
-- duebird_migrator. As in 001, the policy fails when no organization is set.

CREATE TABLE customers (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  public_id       uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  organization_id bigint NOT NULL REFERENCES organizations (id),
  name            text NOT NULL,
  email           text,
  phone           text,
  address         text,
  tax_id          text,
  -- Minor units. Credit notes will change it; no request can.
  credit_balance  bigint NOT NULL DEFAULT 0 CHECK (credit_balance BETWEEN 0 AND 100000000000),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  -- What invoices refer to, so an invoice can't name another organization's customer.
  UNIQUE (organization_id, id)
);
ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY organization_isolation ON customers
  USING (organization_id = current_setting('app.current_org')::bigint)
  WITH CHECK (organization_id = current_setting('app.current_org')::bigint);

-- DELETE is a real one: a hidden row would keep the personal data (SC-CUS-1.2).
GRANT SELECT, INSERT, DELETE ON customers TO duebird_api;
GRANT UPDATE (name, email, phone, address, tax_id, updated_at) ON customers TO duebird_api;
