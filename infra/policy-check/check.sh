#!/usr/bin/env bash
# ADR-010 gate: prove the cluster actually enforces NetworkPolicy before anyone
# trusts the staging/prod wall (RA-011). A policy the CNI ignores is a silent
# no-op, so we don't assume — we test. If a connection that MUST be blocked
# gets through, this exits non-zero and setup stops.
#
# Two checks, so a broken cluster can't pass by blocking everything:
#   CONTROL  same-namespace pod -> target : must SUCCEED
#   GATE     other-namespace pod -> target : must be BLOCKED
set -euo pipefail
KUBECTL="${KUBECTL:-kubectl}"
IMG="${PROBE_IMAGE:-busybox:1.37}"
S=duebird-staging
P=duebird-prod

cleanup() { $KUBECTL delete pod -l app=policy-probe -A --ignore-not-found --now >/dev/null 2>&1 || true; }
trap cleanup EXIT
cleanup

echo "policy-check: starting probes (image $IMG)"
# Target: a listener in staging.
$KUBECTL run probe-target -n "$S" --image="$IMG" --labels="app=policy-probe,role=target" \
  --restart=Never --command -- sh -c 'nc -lk -p 8080 -e echo REACHED' >/dev/null
# Clients: one in staging (same namespace), one in prod (cross namespace).
$KUBECTL run probe-client -n "$S" --image="$IMG" --labels="app=policy-probe,role=client" \
  --restart=Never --command -- sh -c 'sleep 3600' >/dev/null
$KUBECTL run probe-client -n "$P" --image="$IMG" --labels="app=policy-probe,role=client" \
  --restart=Never --command -- sh -c 'sleep 3600' >/dev/null

for ns in "$S" "$P"; do
  $KUBECTL wait -n "$ns" --for=condition=Ready pod -l app=policy-probe --timeout=90s >/dev/null
done
IP=$($KUBECTL get pod probe-target -n "$S" -o jsonpath='{.status.podIP}')
echo "policy-check: target at $IP"

# Test by IP so DNS isn't part of the result.
probe() { # namespace -> prints REACHED or nothing
  $KUBECTL exec -n "$1" probe-client -- sh -c "nc -w 4 $IP 8080 2>/dev/null | head -c 20" 2>/dev/null || true
}

control="$(probe "$S")"
gate="$(probe "$P")"

echo "  CONTROL same-namespace -> target: ${control:-<no answer>} (want REACHED)"
echo "  GATE    cross-namespace -> target: ${gate:-<blocked>} (want blocked)"

fail=0
if [ "$control" != "REACHED" ]; then
  echo "FAIL: same-namespace traffic was blocked. The policies are too tight, or the probe is broken." >&2
  fail=1
fi
if [ -n "$gate" ]; then
  echo "FAIL: cross-namespace traffic got through. NetworkPolicy is NOT being enforced." >&2
  echo "      The staging/prod wall (RA-011) does not hold. Recreate with the Calico" >&2
  echo "      variant: ./setup.sh --calico" >&2
  fail=1
fi
[ "$fail" -eq 0 ] && echo "policy-check: PASS — enforcement confirmed, staging/prod wall holds."
exit "$fail"
