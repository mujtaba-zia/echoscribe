FROM node:22-slim

WORKDIR /app
ENV NODE_ENV=production \
    DATA_DIR=/app/data

COPY package*.json ./
RUN mkdir -p /app/data && chown node:node /app/data && npm install --omit=dev && npm cache clean --force

COPY src ./src

# Saved call history lives here; mount a volume to keep it across restarts.
VOLUME ["/app/data"]

USER node
CMD ["node", "src/index.js"]
