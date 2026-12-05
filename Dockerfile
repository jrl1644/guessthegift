FROM node:20-alpine
RUN apk add --no-cache tzdata
WORKDIR /app
COPY server.js VERSION ./
COPY public ./public
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV PORT=8080 DATA_DIR=/app/data
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- "http://127.0.0.1:${PORT}/healthz" || exit 1
CMD ["node", "server.js"]
