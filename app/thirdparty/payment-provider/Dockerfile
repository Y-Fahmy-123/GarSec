# The mock payment provider. No dependencies, non-root, read-only root filesystem.
FROM node:22-slim
WORKDIR /app
USER 1000:1000
COPY --chown=node:node server.mjs ./
EXPOSE 8080
CMD ["node", "server.mjs"]
