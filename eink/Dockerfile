# eink/Dockerfile — Minimal linux/arm64 + amd64 headless TDTU E-Ink container (zero extension GUI)
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    TZ=Asia/Ho_Chi_Minh \
    CHROMIUM_PATH=/usr/bin/chromium \
    DATA_DIR=/data \
    CONFIG_PATH=/data/config.json \
    PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1

RUN apt-get update && apt-get install -y --no-install-recommends \
      chromium \
      fonts-noto-core \
      fonts-dejavu-core \
      ca-certificates \
      tzdata \
      dumb-init \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Install single runtime dependency (playwright-core only, using system ARM64/AMD64 chromium)
COPY eink/package.json /app/eink/package.json
RUN npm --prefix /app/eink install --omit=dev --no-audit --no-fund

# Copy ONLY headless scraper/config primitives from lib/ (strips all extension GUI, icons, styles, OAuth, calendar sync)
COPY lib/config.mjs /app/lib/config.mjs
COPY lib/settings.mjs /app/lib/settings.mjs
COPY lib/shared.mjs /app/lib/shared.mjs
COPY lib/dates.mjs /app/lib/dates.mjs
COPY lib/templates.mjs /app/lib/templates.mjs
COPY lib/scrapers.mjs /app/lib/scrapers.mjs
COPY lib/i18n.mjs /app/lib/i18n.mjs
COPY lib/locales/en.mjs /app/lib/locales/en.mjs
COPY lib/locales/vi.mjs /app/lib/locales/vi.mjs

# Copy minimal headless server & CLI
COPY eink/*.mjs /app/eink/
COPY eink/studio.css /app/eink/studio.css
COPY eink/fonts /app/eink/fonts
COPY eink/config.example.json /app/eink/config.example.json

RUN mkdir -p /data && touch /data/.keep && chown -R node:node /app /data

USER node
EXPOSE 8787
VOLUME ["/data"]

HEALTHCHECK --interval=60s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8787) + '/api/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

ENTRYPOINT ["/usr/bin/dumb-init", "--"]
CMD ["node", "/app/eink/cli.mjs", "serve", "--sync-on-start"]
