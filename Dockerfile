# dev: full toolchain, also used to run the test suite in Linux (docker build --target dev).
FROM node:22-alpine AS dev
WORKDIR /app
# Lockfile was written by pnpm 10; pin it so a newer pnpm cannot reject or rewrite it.
RUN corepack enable && corepack prepare pnpm@10 --activate
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm run build

FROM dev AS build
RUN pnpm prune --prod

FROM node:22-alpine
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build /app/package.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
# Migrations are applied on boot from db/*.sql.
COPY --from=build /app/db ./db
USER node
EXPOSE 3000
# busybox wget ships in alpine; no extra package needed.
HEALTHCHECK --interval=15s --timeout=3s --start-period=20s --retries=3 CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["node","dist/src/server.js"]
