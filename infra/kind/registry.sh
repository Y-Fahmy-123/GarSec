#!/usr/bin/env bash
# A registry on this machine that the kind cluster can pull from, to try the charts by
# digest without the forge. Run it after setup, as often as you like.
#
#   ./registry.sh          # then push to localhost:5001/duebird/<service>
#   ./registry.sh delete
#
# It listens on 127.0.0.1 only and has no password: for a throwaway cluster, not for the
# pipeline, whose registry is Gitea.
set -euo pipefail
export MSYS_NO_PATHCONV=1   # Git Bash would rewrite the paths inside the node
NAME=duebird-registry
PORT="${REGISTRY_PORT:-5001}"
IMAGE=registry:2

if [ "${1:-}" = delete ]; then docker rm -fv "$NAME"; exit; fi

docker inspect "$NAME" >/dev/null 2>&1 \
  || docker run -d --name "$NAME" --network kind -p "127.0.0.1:$PORT:5000" "$IMAGE" >/dev/null

for node in $(kind get nodes --name duebird); do
  # On the node, localhost is the node itself. This sends that name to the registry.
  docker exec -i "$node" bash -s "$NAME" "$PORT" <<'NODE'
set -euo pipefail
folder="/etc/containerd/certs.d/localhost:$2"
mkdir -p "$folder"
printf '[host."http://%s:5000"]\n' "$1" > "$folder/hosts.toml"
if ! grep -q 'config_path = "/etc/containerd/certs.d"' /etc/containerd/config.toml; then
  printf '\n[plugins."io.containerd.grpc.v1.cri".registry]\n  config_path = "/etc/containerd/certs.d"\n' >> /etc/containerd/config.toml
  systemctl restart containerd
fi
NODE
done
echo "ready: push to localhost:$PORT/duebird/<service>, and deploy with that name and its digest"
