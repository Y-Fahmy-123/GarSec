#!/usr/bin/env bash
cd "$(dirname "$0")"
docker compose up -d --build >/tmp/spike1-build.log 2>&1 || { tail -20 /tmp/spike1-build.log; exit 1; }
for _ in $(seq 1 60); do docker compose exec -T db psql -h 127.0.0.1 -U postgres duebird -tAc "select 1 from pay_tokens limit 1" >/dev/null 2>&1 && break; sleep 1; done
docker compose exec -T worker python job.py
docker compose exec -T api node test.mjs
