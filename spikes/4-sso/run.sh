#!/usr/bin/env bash
# part1: linking and domains   part2: account takeover from a provider session   part3: the redesign
cd "$(dirname "$0")"; export MSYS_NO_PATHCONV=1
docker compose down -v >/dev/null 2>&1; docker compose up -d --build >/tmp/spike4-build.log 2>&1 || { tail -20 /tmp/spike4-build.log; exit 1; }
for p in 1 2 3; do echo; echo "===== part $p"; docker compose exec -T driver python part$p.py; done
