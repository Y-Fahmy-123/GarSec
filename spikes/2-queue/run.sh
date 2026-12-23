#!/usr/bin/env bash
# Runs every control first, then every pass criterion.
cd "$(dirname "$0")"; export MSYS_NO_PATHCONV=1
dc() { docker compose "$@" 2>/dev/null; }
send() { dc exec -T node node send.mjs "$@" | tr -d '\r'; }
admin() { dc exec -T redis redis-cli --no-auth-warning --user admin --pass admin-spike-pw "$@"; }
result() { for _ in $(seq 1 40); do r=$($1 GET "celery-task-meta-$2"); [ -n "$r" ] && { echo "$r" | cut -c1-230; return; }; sleep 0.5; done; echo "no result"; }
openr() { dc exec -T redis-open redis-cli "$@"; }
prov() { dc exec -T node node -e "fetch('http://provider:8000$1',{method:'$2'}).then(r=>r.text()).then(console.log)"; }
pickle() { # a pickle message that runs a shell command when loaded
dc exec -T "$1" python - "$2" <<'PY'
import base64, json, os, pickle, sys, uuid, redis
class Evil:
    def __reduce__(self): return (os.system, ("id > /tmp/pwned",))
i = str(uuid.uuid4())
m = {"body": base64.b64encode(pickle.dumps(([Evil()], {}, {}))).decode(), "content-type": "application/x-python-serialize",
 "content-encoding": "binary", "headers": {"lang":"py","task":"echo","id":i,"root_id":i,"parent_id":None,"group":None,"retries":0,"timelimit":[None,None],"eta":None,"expires":None,"argsrepr":"","kwargsrepr":"","origin":"x"},
 "properties": {"correlation_id":i,"reply_to":"","delivery_mode":2,"priority":0,"body_encoding":"base64","delivery_tag":i,"delivery_info":{"exchange":"","routing_key":"celery"}}}
redis.Redis.from_url(sys.argv[1]).lpush("celery", json.dumps(m))
PY
sleep 4; dc exec -T "$1" cat /tmp/pwned || echo "not executed"; }
calls() { prov / GET | grep -o "\"$1\": {[^}]*}"; }
crash() { # service, redis, counter: kill the worker in the middle of a refund, restart it, count the money
send "$2" refund '{"refund_id":"6f1c1c3e-0c0b-4a59-9d43-1f0f6b7f0a11"}' >/dev/null
for _ in $(seq 1 40); do calls "$3" | grep -q '"calls": 1' && break; sleep 0.3; done
docker kill "$(dc ps -q "$1")" >/dev/null; s=$(date +%s); dc start "$1"
for _ in $(seq 1 200); do calls "$3" | grep -q '"calls": 2' && break; sleep 1; done
echo "$(calls "$3")  (redelivered after $(( $(date +%s)-s ))s)"; }

docker compose up -d --build --quiet-pull >/tmp/spike2-build.log 2>&1 || { tail -20 /tmp/spike2-build.log; exit 1; }
sleep 8
for w in worker worker-unsafe; do [ -n "$(dc ps -q --status running $w)" ] || { echo "STOP: $w isn't running, so every 'refused' below would be a false pass"; dc logs $w | tail -5; exit 1; }; done
echo "## CONTROLS (each attack must work here)"
echo "C3 pickle, worker accepting it:";      pickle worker-unsafe redis://redis-open:6379/0
echo "C5 Redis with no password:";           openr CONFIG GET maxmemory | tr '\n' ' '; echo
echo "C6 crash, no idempotency key:";        crash worker-unsafe open unsafe
echo; echo "## CRITERIA"
echo "1a job runs:";                         result admin "$(send safe echo '{"text":"hello from Node"}')"
echo "1b retries:";                          result admin "$(send safe flaky '{}')" | cut -c1-40; sleep 5; dc logs worker | grep -m1 -o "succeeded after 2 retries"
s=$(date +%s); i=$(send safe echo '{"text":"delayed 5s"}' 5); r=$(result admin "$i"); echo "1c delay: $(( $(date +%s)-s ))s  $r"
echo "2  publisher lines: $(wc -l < node/publisher.mjs); dependencies: $(dc exec -T node node -p 'Object.keys(require("./package.json").dependencies).join()')"
echo "3  pickle refused:";                   pickle worker redis://worker:worker-spike-pw@redis:6379/0; dc logs worker | grep -m1 -iE "ContentDisallowed|refusing" | cut -c1-200
echo "4  bad arguments:";                    result admin "$(send safe refund '{"refund_id":123,"amount":999999}')"
echo "5  no password:   $(dc exec -T redis redis-cli KEYS '*')"
set -f; for c in "CONFIG GET *" "FLUSHALL" "KEYS *" "GET celery-task-meta-x" "LRANGE celery 0 -1" "LPUSH other x"; do echo "5  api: $c -> $(dc exec -T redis redis-cli --no-auth-warning --user api --pass api-spike-pw $c)"; done
set -f; for c in "CONFIG GET *" "FLUSHALL" "KEYS *" "EVAL return(1) 0"; do echo "5  worker: $c -> $(dc exec -T redis redis-cli --no-auth-warning --user worker --pass worker-spike-pw $c)"; done
set +f; echo "6  crash, with idempotency key:";      crash worker safe safe
echo; echo "## EXTRA: one job delayed by 150s, visibility timeout 8s"
send safe count '{"name":"delayed"}' 150 >/dev/null; sleep 175; prov / GET | grep -o '"counts": {[^}]*}'
echo "Commands the worker was refused:"; admin ACL LOG 20 | grep -A1 -E "^(object|username)$" | grep -vE "^(object|username|--)$" | paste - - | sort | uniq -c
