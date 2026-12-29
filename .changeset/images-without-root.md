---
'@flakemetry/api': minor
---

The api, the worker, the dashboard and the migrations run as user 1000 in their containers. Before, `docker compose` ran them as root. Nothing has to change in a stack without mounts of its own. If you mount plugins or a CA certificate, make them readable for that user, for example with `chmod -R a+rX plugins`.

The images hold no npm, pnpm, yarn or corepack, and each is smaller, the one with the migrations by 34 MB. An older compose file or chart that migrates with `corepack pnpm exec prisma migrate deploy` still works with the new image, and the new files work with the older images. In a command of your own, run `node_modules/.bin/prisma` in place of `corepack pnpm exec prisma`.
