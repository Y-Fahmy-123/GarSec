#!/usr/bin/env bash
cd "$(dirname "$0")"; export MSYS_NO_PATHCONV=1
dc() { docker compose "$@" 2>/dev/null; }
call() { dc exec -T caller python call.py "$@"; }
docker compose up -d --build >/tmp/spike3-build.log 2>&1 || { tail -20 /tmp/spike3-build.log; exit 1; }
sleep 8
echo "1  sandbox with Docker's default seccomp profile: $(dc logs renderer-default-seccomp | grep -oE '^.*(ready|sandboxing failed!)' | sed 's/.*| //' | head -1)"
echo "1  user: $(dc exec -T renderer id -un), privileged: $(docker inspect -f '{{.HostConfig.Privileged}} caps added {{.HostConfig.CapAdd}} dropped {{.HostConfig.CapDrop}}' "$(dc ps -q renderer)")"
echo; echo "C2 CONTROL hostile HTML, normal network:"; call renderer-unsafe hostile.html unsafe.pdf; sleep 2; dc logs canary --no-log-prefix | sort | uniq -c
n=$(dc logs canary --no-log-prefix | grep -c HIT)
echo "2  hostile HTML, real setup:"; call renderer hostile.html safe.pdf; sleep 2; echo "   new canary hits: $(( $(dc logs canary --no-log-prefix | grep -c HIT) - n ))"
echo "2  even without request blocking, can the container reach anything?"
for t in canary:80 169.254.169.254:80 1.1.1.1:443; do echo "   $t -> $(docker compose exec -T renderer timeout 4 bash -c "echo > /dev/tcp/${t/://} && echo CONNECTED" 2>&1 | head -1 || true) [exit $(docker compose exec -T renderer timeout 4 bash -c "echo > /dev/tcp/${t/://}" >/dev/null 2>&1; echo $?)]"; done
echo; for i in 1 2 3; do echo "4  $(call renderer invoice.html invoice.pdf)"; done
(for i in $(seq 1 40); do call renderer invoice.html i.pdf; done >/dev/null) & sleep 1
echo "1  page processes compared with the container's own namespaces:"; docker compose exec -T renderer bash -s < renderer-check.sh | sort | uniq -c; wait
echo "4  peak memory: $(dc exec -T renderer sh -c 'cat /sys/fs/cgroup/memory.peak 2>/dev/null || cat /sys/fs/cgroup/memory/memory.max_usage_in_bytes' | awk '{printf "%d MB", $1/1048576}')"
echo "5  endless page, scripts on (unsafe renderer): $(call renderer-unsafe endless.html e.pdf)"
echo "5  next invoice there still renders: $(call renderer-unsafe invoice.html e2.pdf)"
echo "5  endless page, real setup: $(call renderer endless.html e.pdf)"
mkdir -p out; for f in invoice safe unsafe; do docker compose cp caller:/w/$f.pdf out/$f.pdf >/dev/null 2>&1; done
