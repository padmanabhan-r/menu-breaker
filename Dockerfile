# One container runs the whole app: the call server, which also serves the built page.
FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json tsconfig.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/model/package.json packages/model/
COPY packages/protocol/package.json packages/protocol/
COPY packages/ui/package.json packages/ui/
RUN pnpm install --frozen-lockfile
COPY apps apps
COPY packages packages
RUN pnpm --filter @mb/web build
ENV MB_HOST=0.0.0.0 MB_TRUST_PROXY=1 NODE_ENV=production
EXPOSE 8787
CMD ["pnpm", "--filter", "@mb/server", "serve"]
