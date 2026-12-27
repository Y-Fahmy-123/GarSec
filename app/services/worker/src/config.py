"""Settings come from the environment, and a missing one stops the start. Each
process gets its own (SC-X.18): worker-money has the provider's key, and the
others refuse to start with it."""
import os
from urllib.parse import quote, urlsplit


def required(name, env=os.environ):
    value = env.get(name)
    if not value:
        raise RuntimeError(f"missing required environment variable {name}")
    return value


def broker_url(user, env=os.environ):
    password = quote(required("JOBS_REDIS_PASSWORD", env), safe="")
    return f"redis://{user}:{password}@{required('JOBS_REDIS_HOST', env)}:{env.get('JOBS_REDIS_PORT') or 6379}/0"


def database(user, env=os.environ):
    return {"host": required("DATABASE_HOST", env), "port": int(env.get("DATABASE_PORT") or 5432),
            "dbname": required("DATABASE_NAME", env), "user": user, "password": required("DATABASE_PASSWORD", env)}


def refuse_provider_key(env=os.environ):
    if env.get("PAYMENT_PROVIDER_KEY"):
        raise RuntimeError("PAYMENT_PROVIDER_KEY belongs to worker-money only")


def vendor(name, env=os.environ):
    """A vendor's address and key: `PAYMENT_PROVIDER`, `TAX_PROVIDER` or `SMS_PROVIDER`."""
    url = required(f"{name}_URL", env).rstrip("/")
    is_mock = env.get(f"{name}_IS_MOCK") == "true"
    if not is_mock and urlsplit(url).scheme != "https":
        raise RuntimeError(f"{name}_URL must be https, except for the mock")
    return {"url": url, "key": required(f"{name}_KEY", env), "is_mock": is_mock}


def provider(env=os.environ):
    return vendor("PAYMENT_PROVIDER", env)


def webhook_signing_key(env=os.environ):
    key = required("WEBHOOK_SIGNING_KEY", env)
    if len(key) < 32:
        raise RuntimeError("WEBHOOK_SIGNING_KEY needs at least 32 characters")
    return key


def files(env=os.environ):
    return {"url": required("FILES_URL", env).rstrip("/"), "bucket": required("FILES_BUCKET", env),
            "access_key": "duebird-worker", "secret_key": required("FILES_PASSWORD", env)}
