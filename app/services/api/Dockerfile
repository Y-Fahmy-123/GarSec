# Duebird API image. Multi-stage, runs as a non-root user with a read-only root
# filesystem (the Helm chart enforces both), so it matches what deploys.
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
# The base image can be weeks behind Debian's security updates. And it brings npm,
# with dozens of packages of its own that nothing here runs.
RUN apt-get update -qq && apt-get upgrade -yqq && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn*
# Drop to a non-root user (`node`). Numeric, because Kubernetes can't verify
# runAsNonRoot against a user name and refuses to start the pod.
USER 1000:1000
COPY --chown=node:node --from=deps /app/node_modules ./node_modules
COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src
EXPOSE 8080
CMD ["node", "src/index.js"]
