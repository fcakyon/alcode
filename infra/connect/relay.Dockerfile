FROM node:26.14.0-bookworm-slim
WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml .pnpmfile.cjs ./
COPY patches patches
COPY packages packages
COPY infra/relay/package.json infra/relay/package.json
RUN npm install --global pnpm@12.26.0 && pnpm --filter 't3code-relay...' install --frozen-lockfile --ignore-scripts
RUN mkdir /data && chown node /data
COPY infra/relay infra/relay
COPY scripts/apply-alcode-brand.ts scripts/
RUN node scripts/apply-alcode-brand.ts
WORKDIR /app/infra/relay
USER node
EXPOSE 8081
CMD ["node", "src/netcup/server.ts"]
