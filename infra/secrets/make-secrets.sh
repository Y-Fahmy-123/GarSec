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
# Generate a signing key if one isn't supplied.
SIGNING_KEY="${SIGNING_KEY:-$(openssl rand -base64 48)}"

# --dry-run | apply so re-running updates rather than erroring.
$KUBECTL create secret generic duebird-app -n "$NS" \
  --from-literal=postgres-password="$POSTGRES_PASSWORD" \
  --from-literal=db-password="$DB_PASSWORD" \
  --from-literal=db-migrator-password="$DB_MIGRATOR_PASSWORD" \
  --from-literal=redis-password="$REDIS_PASSWORD" \
  --from-literal=keycloak-db-password="$KEYCLOAK_DB_PASSWORD" \
  --from-literal=keycloak-admin-password="$KEYCLOAK_ADMIN_PASSWORD" \
  --from-literal=keycloak-admin-client-secret="$KEYCLOAK_ADMIN_CLIENT_SECRET" \
  --from-literal=signing-key="$SIGNING_KEY" \
  --dry-run=client -o yaml | $KUBECTL apply -f -
echo "secrets created in $NS (values came from the environment, not from git)"
