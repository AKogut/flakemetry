import { getHeapStatistics } from 'node:v8'

import { createPrismaClient, IngestionQueue } from '@flakemetry/db'

import { createWorker } from '../runner'

const MEBIBYTE = 1024 * 1024

const prisma = createPrismaClient()
const worker = createWorker(prisma, new IngestionQueue(prisma), { provider: null })

const startedAt = Date.now()
const processed = await worker.tick()
const durationMs = Date.now() - startedAt
await prisma.$disconnect()

process.stdout.write(
  JSON.stringify({
    processed,
    durationMs,
    heapLimitMb: Math.round(getHeapStatistics().heap_size_limit / MEBIBYTE),
    peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
  }),
)
