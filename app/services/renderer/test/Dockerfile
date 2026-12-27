FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
COPY app/services/renderer/requirements-test.txt ./
RUN pip install --no-cache-dir --root-user-action=ignore --require-hashes -r requirements-test.txt
COPY app/services/renderer/seccomp ./seccomp
COPY app/services/renderer/test ./test
USER 1000:1000
CMD ["pytest", "-q", "-p", "no:cacheprovider", "test"]
