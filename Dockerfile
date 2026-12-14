# TestForge control plane + Playwright browsers in one image.
# The Playwright image tag must match @playwright/test in package-lock.json.
FROM mcr.microsoft.com/playwright:v1.66.0-noble

WORKDIR /app
ENV NODE_ENV=production \
    PORT=4000 \
    TF_HOST=0.0.0.0 \
    TF_DATA_DIR=/data \
    TF_ADMIN_PORT=4001 \
    PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

# Workspace manifests first for layer caching.
COPY package.json package-lock.json tsconfig.base.json ./
COPY framework/package.json framework/
COPY server/package.json server/
COPY demo-app/package.json demo-app/
COPY mcp/package.json mcp/
RUN npm ci --no-audit --no-fund --include=dev

COPY . .

VOLUME ["/data", "/app/framework/.auth", "/app/framework/baselines", "/app/framework/projects"]
EXPOSE 4000 4001 4100

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://localhost:4000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]
