# Built locally from source - only the official Node base image is pulled (no prebuilt app images).
FROM node:24-alpine

ENV NODE_ENV=production \
    PORT=80 \
    DATA_DIR=/data

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server ./server
COPY shared ./shared
COPY public ./public

RUN mkdir -p /data && chown -R node:node /data /app

# Runs as non-root; binding port 80 is allowed via net.ipv4.ip_unprivileged_port_start=0 (see docker-compose.yml)
USER node

EXPOSE 80
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:80/healthz || exit 1

CMD ["node", "server/index.js"]
