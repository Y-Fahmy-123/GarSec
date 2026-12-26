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


def provider(env=os.environ):
    url = required("PAYMENT_PROVIDER_URL", env).rstrip("/")
    is_mock = env.get("PAYMENT_PROVIDER_IS_MOCK") == "true"
    if not is_mock and urlsplit(url).scheme != "https":
        raise RuntimeError("PAYMENT_PROVIDER_URL must be https, except for the mock")
    return {"url": url, "key": required("PAYMENT_PROVIDER_KEY", env), "is_mock": is_mock}
