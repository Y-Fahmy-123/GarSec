# Create the Duebird cluster and apply the security baseline, then prove the
# network policies enforce (ADR-010). Stops if they don't.
#   .\setup.ps1            # kindnet
#   .\setup.ps1 -Calico    # Calico, if the gate fails with kindnet
param([switch]$Calico)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
$cfg = if ($Calico) { "kind/cluster-calico.yaml" } else { "kind/cluster.yaml" }

Write-Host "==> creating cluster from $cfg"
kind create cluster --config $cfg

if ($Calico) {
  Write-Host "==> installing Calico"
  kubectl apply -f https://raw.githubusercontent.com/projectcalico/calico/v3.28.2/manifests/calico.yaml
  kubectl -n kube-system rollout status ds/calico-node --timeout=180s
}

Write-Host "==> the renderer's seccomp profile, on every node (ADR-006)"
foreach ($node in (kind get nodes --name duebird)) {
  docker exec $node mkdir -p /var/lib/kubelet/seccomp/duebird
  docker cp ../app/services/renderer/seccomp/renderer.json "${node}:/var/lib/kubelet/seccomp/duebird/renderer.json"
}

Write-Host "==> namespaces, policies, RBAC"
kubectl apply -f namespaces.yaml
kubectl apply -f policies/
kubectl apply -f rbac/

Write-Host "==> proving NetworkPolicy enforcement (ADR-010 gate)"
# Git's own Bash: a plain `bash` is WSL's on most Windows machines, and doesn't see this
# kubectl or its configuration.
$bash = Join-Path (Split-Path (Split-Path (Get-Command git).Source)) "bin/bash.exe"
if (-not (Test-Path $bash)) { throw "Git Bash wasn't found at $bash. Run policy-check/check.sh yourself before you go on." }
& $bash policy-check/check.sh
if ($LASTEXITCODE -ne 0) { throw "The network policies aren't proven to enforce. Don't deploy to this cluster." }

Write-Host "==> done. Next: create secrets with secrets/make-secrets.sh for each namespace."
