#!/usr/bin/env bash
# Writes app/.env from .env.example, with a random value for everything that's empty.
# For local use only: the cluster's secrets come from infra/secrets/make-secrets.sh.
#
#   ./make-env.sh           # refuses to replace an .env that's already there
set -euo pipefail
cd "$(dirname "$0")"

if [ -e .env ]; then
  echo "app/.env is already there. Move it away first if you want a new one." >&2
  exit 1
fi

umask 077
while IFS= read -r line || [ -n "$line" ]; do
  case "$line" in
    FILES_MASTER_KEY=) echo "$line$(openssl rand -base64 32)" ;;
    API_TOKEN_SIGNING_KEY=)
      echo "$line$(openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 2>/dev/null \
        | openssl pkcs8 -topk8 -nocrypt -outform DER | openssl base64 -A)" ;;
    [A-Z]*=) echo "$line$(openssl rand -hex 24)" ;;
    *) echo "$line" ;;
  esac
done < .env.example > .env.new
mv .env.new .env
echo "Wrote app/.env."
