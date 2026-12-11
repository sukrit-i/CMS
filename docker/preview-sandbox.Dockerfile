# WebPilot preview sandbox — install + run customer frontend inside the container only.
# Prefer: docker run --runtime=runsc ... when gVisor is available.
FROM node:22-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable \
  && corepack prepare pnpm@9.15.0 --activate \
  && npm install -g npm@10 yarn@1.22.22

WORKDIR /workspace

ENV CHOKIDAR_USEPOLLING=true \
    WATCHPACK_POLLING=true \
    CI=true

# Network egress should be restricted at `docker run` time via a registry-only proxy
# (e.g. HTTP_PROXY/HTTPS_PROXY pointing at an allowlisted npm registry proxy).

EXPOSE 5173 3000 4173

CMD ["bash", "-lc", "echo 'WebPilot preview sandbox ready'; sleep infinity"]
