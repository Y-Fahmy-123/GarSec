# Starts the `redis-jobs` instance (ADR-004). app/compose.yaml, the worker's tests
# and the cluster all run this file, so the access rules are the same everywhere.
#
# The default user is off, and each service has its own, limited to the keys and
# commands it uses. A worker has its queue, that queue's binding and its own
# unfinished jobs, so neither worker can see or add to the other's (SC-X.18). The
# API can add to `general` only: no request may start a money job.
consume="+ping +client|setinfo +brpop +rpop +lpush +rpush +llen +hset +hget +hdel +zadd +zrem +zrange +sadd +srem +smembers +exists +set +get +del +pexpire +evalsha +script|load +multi +exec +discard +watch +unwatch"
exec redis-server --save "" --maxmemory "${REDIS_MAX_MEMORY:-40mb}" --maxmemory-policy noeviction \
  --user default off \
  --user duebird_api on ">$REDIS_API_PASSWORD" "~general" -@all +lpush +ping "+client|setinfo" \
  --user duebird_general on ">$REDIS_GENERAL_PASSWORD" "~general" "~general.unacked*" "~_kombu.binding.general" "~_kombu.binding_permanent.general" -@all $consume \
  --user duebird_money on ">$REDIS_MONEY_PASSWORD" "~money" "~money.unacked*" "~_kombu.binding.money" "~_kombu.binding_permanent.money" -@all $consume \
  --user duebird_beat on ">$REDIS_BEAT_PASSWORD" "~general" "~money" "~_kombu.binding.general" "~_kombu.binding_permanent.general" "~_kombu.binding.money" "~_kombu.binding_permanent.money" -@all +lpush +llen +exists +sadd +smembers +multi +exec +ping "+client|setinfo"
