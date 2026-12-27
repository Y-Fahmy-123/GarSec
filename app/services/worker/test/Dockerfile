FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY app/services/worker/requirements.txt app/services/worker/requirements-test.txt ./
RUN pip install --no-cache-dir --root-user-action=ignore --require-hashes -r requirements.txt -r requirements-test.txt
COPY deploy/duebird-data/files/*-duebird-*.sql /sql/roles/
COPY app/services/api/src/db/migrations /sql/migrations
COPY app/services/worker/src ./src
COPY app/services/worker/test ./test
# Celery wants the user to have a name.
RUN useradd --uid 1000 --no-create-home worker
USER 1000:1000
CMD ["pytest", "-q", "-p", "no:cacheprovider", "test"]
