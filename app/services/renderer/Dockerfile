# The PDF renderer (ADR-006): our own small image, with nothing in it but Python,
# Playwright and its headless Chromium. Run it with seccomp/renderer.json, or
# Chromium's sandbox can't start and neither does the service.
FROM python:3.12-slim
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 PLAYWRIGHT_BROWSERS_PATH=/browsers HOME=/tmp
COPY requirements.txt ./
# The base image can be weeks behind Debian's security updates, and the libraries
# under Chromium matter here. libatomic1 is for Playwright's own driver.
RUN apt-get update -qq && apt-get upgrade -yqq && apt-get install -yqq --no-install-recommends libatomic1 \
  && pip install --no-cache-dir --root-user-action=ignore --require-hashes -r requirements.txt \
  && playwright install --with-deps --only-shell chromium \
  && rm -rf /var/lib/apt/lists/* \
  && useradd --uid 1000 --no-create-home renderer
COPY server.py ./
USER 1000:1000
EXPOSE 9000
CMD ["python", "server.py"]
