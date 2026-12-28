import { defineConfig } from 'prisma/config'

import { migrationUrl, trustTheSameCertificatesAsNode } from './src/migration-connection'

trustTheSameCertificatesAsNode(process.env)

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'tsx prisma/seed.ts',
  },
  datasource: {
    url: migrationUrl(process.env.DATABASE_URL),
  },
})
