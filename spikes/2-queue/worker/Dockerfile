FROM python:3.12-slim
RUN pip install --no-cache-dir "celery[redis]==5.7.0" packaging "pydantic>=2"
RUN useradd -m app
USER app
WORKDIR /home/app
COPY app.py .
CMD ["celery", "-A", "app", "worker", "-c", "1", "-l", "INFO", "--without-gossip", "--without-mingle", "--without-heartbeat"]
