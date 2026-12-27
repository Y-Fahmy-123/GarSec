#!/usr/bin/env bash
# Create the Duebird cluster and apply the security baseline, then PROVE the
# network policies enforce. If they don't, this stops (ADR-010).
#
#   ./setup.sh            # kindnet (default CNI)
#   ./setup.sh --calico   # disable kindnet, install Calico (use if the gate fails)
set -euo pipefail
cd "$(dirname "$0")"
CALICO=0; [ "${1:-}" = "--calico" ] && CALICO=1
CFG=kind/cluster.yaml; [ "$CALICO" = 1 ] && CFG=kind/cluster-calico.yaml

echo "==> creating cluster from $CFG"
kind create cluster --config "$CFG"

if [ "$CALICO" = 1 ]; then
  echo "==> installing Calico"
  kubectl apply -f https://raw.githubusercontent.com/projectcalico/calico/v3.28.2/manifests/calico.yaml
  kubectl -n kube-system rollout status ds/calico-node --timeout=180s
fi

echo "==> the renderer's seccomp profile, on every node (ADR-006)"
for node in $(kind get nodes --name duebird); do
  docker exec "$node" mkdir -p /var/lib/kubelet/seccomp/duebird
  docker cp ../app/services/renderer/seccomp/renderer.json "$node:/var/lib/kubelet/seccomp/duebird/renderer.json"
done

echo "==> namespaces, policies, RBAC"
kubectl apply -f namespaces.yaml
kubectl apply -f policies/
kubectl apply -f rbac/

echo "==> proving NetworkPolicy enforcement (ADR-010 gate)"
./policy-check/check.sh

echo "==> done. Next: create secrets with secrets/make-secrets.sh for each namespace."
