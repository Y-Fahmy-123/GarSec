FROM node:22-slim
WORKDIR /test
COPY *.mjs *.js ./
USER node
CMD ["node", "--test", "edge.test.js"]
