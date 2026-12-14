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

# Test tools on a headless Java runtime: k6 and Apache JMeter (performance), OWASP ZAP (security scans). k6 and
# JMeter are checked against their projects' checksum files; ZAP publishes none, so its sha256 is pinned here
# (GitHub's asset digest for the release).
ARG TARGETARCH=amd64
ARG K6_VERSION=2.4.0
ARG JMETER_VERSION=5.6.3
ARG ZAP_VERSION=2.17.1
ARG ZAP_SHA256=422ef5424c291a6ed7154894e83df3f4e6fbad511465c0ceaf0fc47b0eb24a58
RUN set -eux; \
    apt-get update; \
    apt-get install -y --no-install-recommends openjdk-21-jre-headless curl ca-certificates; \
    rm -rf /var/lib/apt/lists/*; \
    cd /tmp; \
    k6=k6-v${K6_VERSION}-linux-${TARGETARCH}; \
    curl -fsSLO https://github.com/grafana/k6/releases/download/v${K6_VERSION}/${k6}.tar.gz; \
    curl -fsSL https://github.com/grafana/k6/releases/download/v${K6_VERSION}/k6-v${K6_VERSION}-checksums.txt | grep " ${k6}.tar.gz$" | sha256sum -c -; \
    tar -xzf ${k6}.tar.gz -C /opt; ln -s /opt/${k6}/k6 /usr/local/bin/k6; \
    jm=apache-jmeter-${JMETER_VERSION}; \
    curl -fsSLO https://archive.apache.org/dist/jmeter/binaries/${jm}.tgz; \
    echo "$(curl -fsSL https://archive.apache.org/dist/jmeter/binaries/${jm}.tgz.sha512 | cut -d' ' -f1)  ${jm}.tgz" | sha512sum -c -; \
    tar -xzf ${jm}.tgz -C /opt; \
    curl -fsSL -o zap.tar.gz https://github.com/zaproxy/zaproxy/releases/download/v${ZAP_VERSION}/ZAP_${ZAP_VERSION}_Linux.tar.gz; \
    echo "${ZAP_SHA256}  zap.tar.gz" | sha256sum -c -; \
    tar -xzf zap.tar.gz -C /opt; \
    rm -f /tmp/*.tar.gz /tmp/*.tgz; \
    k6 version; java -version
ENV TF_JMETER_HOME=/opt/apache-jmeter-${JMETER_VERSION} \
    TF_ZAP_HOME=/opt/ZAP_${ZAP_VERSION}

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
