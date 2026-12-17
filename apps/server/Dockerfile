# syntax=docker/dockerfile:1
# Email Blast web app for Linux: Node 22 serving the same screens as the desktop app behind a password sign-in.
# Needs BuildKit (the default builder since Docker 23 and for docker compose).
#
#   From a repository checkout, building everything (context = repository root):
#     docker build -f apps/server/Dockerfile -t email-blast-server .
#   From the release tarball (deploy/linux + prebuilt app/), as docker-compose.yml does it:
#     docker build --build-arg APP_FROM=prebuilt -t email-blast-server .
ARG APP_FROM=source

# UI, build/resources (Worker bundle, migrations, agent) and the server bundle, built from the workspace.
FROM node:22-slim AS source
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo
# package.json pins pnpm ("packageManager"); the lockfile alone is enough to fetch every package.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile \
      --filter "@email-blast/server..." --filter "@email-blast/ui..." \
      --filter "@email-blast/worker..." --filter "@email-blast/agent..." \
 && pnpm --filter @email-blast/ui build \
 && node scripts/build-resources.mjs \
 && pnpm --filter @email-blast/server build \
 && mkdir -p /out/dist \
 && cp apps/server/dist/server.mjs /out/dist/ \
 && cp -r packages/ui/dist /out/ui \
 && cp -r build/resources /out/resources

# The same three folders, already built: the app/ folder of the release tarball.
FROM scratch AS prebuilt
COPY app/ /out/

FROM ${APP_FROM} AS app

# Runtime: only the built files (root-owned, read-only for the app), data in /data, running as user node.
FROM node:22-slim
LABEL org.opencontainers.image.title=email-blast-server
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data UI_DIR=/app/ui RESOURCES_DIR=/app/resources
WORKDIR /app
COPY --from=app /out/ /app/
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/app-config').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "dist/server.mjs"]
