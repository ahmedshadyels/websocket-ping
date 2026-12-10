FROM node:24-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY server.mjs ./

ENV PORT=8080
EXPOSE 8080
USER node

HEALTHCHECK --interval=15s --timeout=3s --start-period=5s --retries=3 \
  CMD ["node", "--input-type=module", "-e", "const url = 'http://127.0.0.1:' + process.env.PORT + '/healthz'; if (!(await fetch(url)).ok) process.exit(1)"]

CMD ["node", "server.mjs"]
