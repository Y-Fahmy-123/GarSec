# The worker image, for worker-general, worker-money and the scheduler: they
# differ only in command and settings. Non-root, read-only root filesystem.
FROM python:3.12-slim AS runtime
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY requirements.txt ./
RUN pip install --no-cache-dir --root-user-action=ignore --require-hashes -r requirements.txt
COPY src ./src
# Celery wants the user to have a name.
RUN useradd --uid 1000 --no-create-home worker
USER 1000:1000
CMD ["celery", "-A", "src.general", "worker", "-Q", "general", "-c", "2", "-l", "INFO", "--without-gossip", "--without-mingle", "--without-heartbeat"]
