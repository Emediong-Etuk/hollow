# Dependencies
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev

# The website. Published numbers come from the saved result files.
FROM node:22-bookworm-slim AS web
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY runs ./runs
COPY eval/results ./eval/results
COPY web ./web
RUN npm run build

# Postgres 16 server and client tools, plus Node. Scratch Postgres runs inside this container, on localhost only.
FROM postgres:16-bookworm
COPY --from=node:22-bookworm-slim /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY scripts ./scripts
COPY rules ./rules
COPY src ./src
COPY --from=web /app/web/dist ./web/dist
ENV NODE_ENV=production SCRATCH_DIR=/var/lib/hollow WORK_DIR=/var/lib/hollow-work PG_BIN=/usr/lib/postgresql/16/bin
# The cluster is created at build time, because the free server's small CPU share makes that slow at start-up.
RUN useradd --system hollow \
 && install -d -o postgres -g postgres /var/lib/hollow \
 && install -d -o hollow -g hollow /var/lib/hollow-work \
 && bash scripts/scratch.sh up && bash scripts/scratch.sh down
ENTRYPOINT ["bash", "scripts/entrypoint.sh"]
