FROM node:22-slim
WORKDIR /app
RUN npm init -y >/dev/null && npm install --no-audit --no-fund redis@6
COPY *.mjs ./
