FROM mcr.microsoft.com/playwright/python:v1.60.0-noble
RUN pip install --no-cache-dir --break-system-packages playwright==1.60.0
USER pwuser
WORKDIR /srv
COPY server.py .
CMD ["python3", "-u", "server.py"]
