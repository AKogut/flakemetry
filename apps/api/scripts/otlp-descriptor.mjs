import { writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import protobuf from 'protobufjs'

export const PROTO_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'proto')
export const PROTO_FILES = [
  'opentelemetry/proto/collector/trace/v1/trace_service.proto',
  'google/rpc/status.proto',
  'google/rpc/error_details.proto',
]
export const DESCRIPTOR_PATH = resolve(PROTO_DIR, '..', 'src', 'otlp-descriptor.json')

export const loadVendoredProtos = () => {
  const root = new protobuf.Root()
  root.resolvePath = (_origin, target) => resolve(PROTO_DIR, target)
  root.loadSync(PROTO_FILES)
  return root.toJSON()
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  writeFileSync(DESCRIPTOR_PATH, `${JSON.stringify(loadVendoredProtos(), null, 2)}\n`)
  process.stdout.write(`wrote ${DESCRIPTOR_PATH}\n`)
}
