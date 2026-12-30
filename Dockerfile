FROM node:24-bookworm-slim

ARG HUDDLE_TIMETREE_DIRECT_EXPORT=0

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tesseract-ocr tesseract-ocr-eng tzdata \
    && if [ "$HUDDLE_TIMETREE_DIRECT_EXPORT" = "1" ]; then \
        apt-get install -y --no-install-recommends python3-venv \
        && python3 -m venv /opt/timetree-exporter \
        && /opt/timetree-exporter/bin/pip install --no-cache-dir 'timetree-exporter==1.0.0'; \
    fi \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0700 -o node -g node /var/lib/family-huddle /var/lib/family-huddle-backups

WORKDIR /app
COPY package.json server.js snap.js wall-pairing.js calendar.js calendar-import.js household.js prices.js receipt-ocr.js two-factor.js backups.js widgets.js ./
COPY public/ ./public/
COPY tools/timetree-migration/ ./tools/timetree-migration/
RUN chmod -R a=rX /app

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3000 \
    HUDDLE_DATA_DIR=/var/lib/family-huddle \
    HUDDLE_BACKUP_ROOT=/var/lib/family-huddle-backups

USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + process.env.PORT + '/session').then(r => { if (!r.ok) process.exit(1) }).catch(() => process.exit(1))"]

CMD ["node", "server.js"]
