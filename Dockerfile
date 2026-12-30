FROM node:22-alpine

ENV NODE_ENV=production
WORKDIR /app

# No dependencies to install: the service uses only the Node.js
# standard library, so the image is just the source.
COPY package.json ./
COPY src ./src

# Run as the unprivileged user bundled with the Node image.
RUN mkdir -p /app/data && chown -R node:node /app
USER node

ENV PORT=3000 HOST=0.0.0.0 DATA_FILE=/app/data/links.json
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=3s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health || exit 1

CMD ["node", "src/server.js"]
