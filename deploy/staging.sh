#!/usr/bin/env bash
# Staging is scaled to nothing when nobody is using it (ADR-010).
#
#   ./staging.sh sleep    # stop every pod; the database's volume is kept
#   ./staging.sh wake     # start them again, datastores first
#
# A deploy wakes staging by itself. Production has no such switch on purpose.
set -euo pipefail
NS=duebird-staging
KUBECTL="${KUBECTL:-kubectl}"
scale() { $KUBECTL scale -n "$NS" "$1" --replicas="$2"; }
ready() { $KUBECTL rollout status -n "$NS" "$1" --timeout=5m; }

case "${1:-}" in
  sleep)
    scale deployment/duebird-web 0
    scale deployment/keycloak 0
    scale deployment/mailpit 0
    scale deployment/redis-sessions 0
    scale statefulset/postgres 0
    ;;
  wake)
    scale statefulset/postgres 1; ready statefulset/postgres
    scale deployment/mailpit 1
    scale deployment/redis-sessions 1; ready deployment/redis-sessions
    scale deployment/keycloak 1; ready deployment/keycloak
    scale deployment/duebird-web 1; ready deployment/duebird-web
    ;;
  *) echo "usage: staging.sh sleep|wake" >&2; exit 2 ;;
esac
