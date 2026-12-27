# The mock payment provider. No dependencies, non-root, read-only root filesystem.
FROM node:22-slim
WORKDIR /app
# The base image can be weeks behind Debian's security updates. And it brings npm,
# with dozens of packages of its own that nothing here runs.
RUN apt-get update -qq && apt-get upgrade -yqq && rm -rf /var/lib/apt/lists/* \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack /usr/local/bin/yarn* /opt/yarn*
USER 1000:1000
COPY --chown=node:node server.mjs ./
EXPOSE 8080
CMD ["node", "server.mjs"]
