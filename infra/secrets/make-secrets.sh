#!/usr/bin/env bash
# Create Duebird's secrets in a namespace from the environment. Values never
# touch disk or git. Run once per namespace.
set -euo pipefail
NS="${1:?usage: make-secrets.sh <namespace>}"
KUBECTL="${KUBECTL:-kubectl}"
: "${POSTGRES_PASSWORD:?set POSTGRES_PASSWORD}"
: "${DB_PASSWORD:?set DB_PASSWORD}"
: "${DB_MIGRATOR_PASSWORD:?set DB_MIGRATOR_PASSWORD}"
: "${REDIS_PASSWORD:?set REDIS_PASSWORD}"
: "${KEYCLOAK_DB_PASSWORD:?set KEYCLOAK_DB_PASSWORD}"
: "${KEYCLOAK_ADMIN_PASSWORD:?set KEYCLOAK_ADMIN_PASSWORD}"
: "${KEYCLOAK_ADMIN_CLIENT_SECRET:?set KEYCLOAK_ADMIN_CLIENT_SECRET}"
: "${KEYCLOAK_WEB_CLIENT_SECRET:?set KEYCLOAK_WEB_CLIENT_SECRET}"
: "${KEYCLOAK_STAFF_CLIENT_SECRET:?set KEYCLOAK_STAFF_CLIENT_SECRET}"
: "${DB_WORKER_PASSWORD:?set DB_WORKER_PASSWORD}"
: "${DB_RECON_PASSWORD:?set DB_RECON_PASSWORD}"
: "${DB_PAYMENTS_PASSWORD:?set DB_PAYMENTS_PASSWORD}"
: "${JOBS_API_PASSWORD:?set JOBS_API_PASSWORD}"
: "${JOBS_GENERAL_PASSWORD:?set JOBS_GENERAL_PASSWORD}"
: "${JOBS_MONEY_PASSWORD:?set JOBS_MONEY_PASSWORD}"
: "${JOBS_BEAT_PASSWORD:?set JOBS_BEAT_PASSWORD}"
: "${PAYMENT_CHECKOUT_KEY:?set PAYMENT_CHECKOUT_KEY}"
: "${PAYMENT_PROVIDER_KEY:?set PAYMENT_PROVIDER_KEY}"
: "${PAYMENT_WEBHOOK_SECRET:?set PAYMENT_WEBHOOK_SECRET}"
: "${TAX_PROVIDER_KEY:?set TAX_PROVIDER_KEY}"
: "${SMS_PROVIDER_KEY:?set SMS_PROVIDER_KEY}"
: "${WEBHOOK_SIGNING_KEY:?set WEBHOOK_SIGNING_KEY}"
: "${FILES_ADMIN_PASSWORD:?set FILES_ADMIN_PASSWORD}"
: "${FILES_API_PASSWORD:?set FILES_API_PASSWORD}"
: "${FILES_WORKER_PASSWORD:?set FILES_WORKER_PASSWORD}"
: "${FILES_MASTER_KEY:?set FILES_MASTER_KEY}"
# What the API accepts. While the secret is being changed: "new,old" (ADR-001).
PAYMENT_WEBHOOK_SECRETS="${PAYMENT_WEBHOOK_SECRETS:-$PAYMENT_WEBHOOK_SECRET}"
# Signs the public API's tokens: an RSA key, PKCS #8 in base64 on one line. A new one is
# made if none is supplied. That only ends the tokens in use, which last 15 minutes anyway.
SIGNING_KEY="${SIGNING_KEY:-$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 | openssl pkcs8 -topk8 -nocrypt -outform DER | openssl base64 -A)}"

# Optional: social sign-in. Then turn on keycloak.googleLogin or githubLogin in
# the duebird-data chart's values.
SOCIAL=()
if [ -n "${GOOGLE_CLIENT_SECRET:-}" ]; then
  SOCIAL+=(--from-literal=google-client-id="${GOOGLE_CLIENT_ID:?set GOOGLE_CLIENT_ID}" --from-literal=google-client-secret="$GOOGLE_CLIENT_SECRET")
fi
if [ -n "${GITHUB_CLIENT_SECRET:-}" ]; then
  SOCIAL+=(--from-literal=github-client-id="${GITHUB_CLIENT_ID:?set GITHUB_CLIENT_ID}" --from-literal=github-client-secret="$GITHUB_CLIENT_SECRET")
fi

# --dry-run | apply so re-running updates rather than erroring.
$KUBECTL create secret generic duebird-app -n "$NS" \
  --from-literal=postgres-password="$POSTGRES_PASSWORD" \
  --from-literal=db-password="$DB_PASSWORD" \
  --from-literal=db-migrator-password="$DB_MIGRATOR_PASSWORD" \
  --from-literal=redis-password="$REDIS_PASSWORD" \
  --from-literal=keycloak-db-password="$KEYCLOAK_DB_PASSWORD" \
  --from-literal=keycloak-admin-password="$KEYCLOAK_ADMIN_PASSWORD" \
  --from-literal=keycloak-admin-client-secret="$KEYCLOAK_ADMIN_CLIENT_SECRET" \
  --from-literal=keycloak-web-client-secret="$KEYCLOAK_WEB_CLIENT_SECRET" \
  --from-literal=keycloak-staff-client-secret="$KEYCLOAK_STAFF_CLIENT_SECRET" \
  --from-literal=db-worker-password="$DB_WORKER_PASSWORD" \
  --from-literal=db-recon-password="$DB_RECON_PASSWORD" \
  --from-literal=db-payments-password="$DB_PAYMENTS_PASSWORD" \
  --from-literal=jobs-api-password="$JOBS_API_PASSWORD" \
  --from-literal=jobs-general-password="$JOBS_GENERAL_PASSWORD" \
  --from-literal=jobs-money-password="$JOBS_MONEY_PASSWORD" \
  --from-literal=jobs-beat-password="$JOBS_BEAT_PASSWORD" \
  --from-literal=payment-checkout-key="$PAYMENT_CHECKOUT_KEY" \
  --from-literal=payment-provider-key="$PAYMENT_PROVIDER_KEY" \
  --from-literal=payment-webhook-secret="$PAYMENT_WEBHOOK_SECRET" \
  --from-literal=payment-webhook-secrets="$PAYMENT_WEBHOOK_SECRETS" \
  --from-literal=tax-provider-key="$TAX_PROVIDER_KEY" \
  --from-literal=sms-provider-key="$SMS_PROVIDER_KEY" \
  --from-literal=webhook-signing-key="$WEBHOOK_SIGNING_KEY" \
  --from-literal=files-admin-password="$FILES_ADMIN_PASSWORD" \
  --from-literal=files-api-password="$FILES_API_PASSWORD" \
  --from-literal=files-worker-password="$FILES_WORKER_PASSWORD" \
  --from-literal=files-master-key="$FILES_MASTER_KEY" \
  --from-literal=signing-key="$SIGNING_KEY" \
  ${SOCIAL[@]+"${SOCIAL[@]}"} \
  --dry-run=client -o yaml | $KUBECTL apply -f -
echo "secrets created in $NS (values came from the environment, not from git)"
