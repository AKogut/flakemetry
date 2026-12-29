FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33 AS base
RUN apk add --no-cache openssl
WORKDIR /app

FROM base AS build
RUN npm install --global corepack@0.36.0 && corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml turbo.json ./
COPY apps ./apps
COPY packages ./packages
RUN chmod -R a+rX . && corepack pnpm install --frozen-lockfile
RUN AUTH_SECRET=build-time-placeholder corepack pnpm turbo run build --filter @flakemetry/api... --filter @flakemetry/worker... --filter @flakemetry/web...

FROM build AS pruned
RUN corepack pnpm --filter @flakemetry/api deploy --legacy --prod --no-optional /prod/api
RUN corepack pnpm --filter @flakemetry/worker deploy --legacy --prod --no-optional /prod/worker
RUN corepack pnpm --filter @flakemetry/db deploy --legacy --prod /prod/migrate
RUN cp -R packages/db/src /prod/migrate/src
RUN set -eu; \
    for target in api worker migrate; do \
      cp -R node_modules/.pnpm/@prisma+client@*/node_modules/.prisma /prod/$target/node_modules/.pnpm/@prisma+client@*/node_modules/; \
      test -f /prod/$target/node_modules/.pnpm/@prisma+client@*/node_modules/.prisma/client/index.js; \
    done
RUN test -x /prod/migrate/node_modules/.bin/prisma && test -x /prod/migrate/node_modules/.bin/tsx
RUN test -x /prod/migrate/node_modules/.pnpm/@prisma+engines@*/node_modules/@prisma/engines/schema-engine-linux-musl*

FROM base AS runtime
RUN rm -r /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx
USER 1000:1000

FROM runtime AS migrate
COPY --chmod=755 deploy/migrate/corepack /usr/local/bin/corepack
COPY --from=pruned /prod/migrate packages/db
WORKDIR /app/packages/db
CMD ["sh", "-c", "node_modules/.bin/prisma migrate deploy && node_modules/.bin/tsx prisma/seed.ts"]

FROM runtime AS api
ENV NODE_ENV=production
COPY --from=pruned /prod/api apps/api
CMD ["node", "apps/api/dist/index.js"]

FROM runtime AS worker
ENV NODE_ENV=production
COPY --from=pruned /prod/worker apps/worker
CMD ["node", "apps/worker/dist/index.js"]

FROM runtime AS web
ENV NODE_ENV=production
COPY --from=build /app/apps/web/.next/standalone ./
COPY --from=build /app/apps/web/.next/static ./apps/web/.next/static
USER root
RUN install -d -o 1000 -g 1000 apps/web/.next/cache apps/web/.next/server/route-cache
USER 1000:1000
CMD ["node", "apps/web/server.js"]
