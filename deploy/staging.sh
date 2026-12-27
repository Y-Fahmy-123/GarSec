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
    for name in edge scheduler worker-general worker-money duebird-web renderer; do scale "deployment/$name" 0; done
    scale deployment/keycloak 0
    scale deployment/mailpit 0
    for name in files-gateway sms-provider tax-provider payment-provider redis-jobs redis-sessions; do scale "deployment/$name" 0; done
    scale statefulset/files 0
    scale statefulset/postgres 0
    ;;
  wake)
    scale statefulset/postgres 1; ready statefulset/postgres
    scale deployment/mailpit 1
    scale statefulset/files 1; ready statefulset/files
    for name in files-gateway sms-provider tax-provider payment-provider redis-jobs redis-sessions; do scale "deployment/$name" 1; ready "deployment/$name"; done
    scale deployment/keycloak 1; ready deployment/keycloak
    for name in renderer duebird-web worker-general worker-money scheduler edge; do scale "deployment/$name" 1; ready "deployment/$name"; done
    ;;
  *) echo "usage: staging.sh sleep|wake" >&2; exit 2 ;;
esac
