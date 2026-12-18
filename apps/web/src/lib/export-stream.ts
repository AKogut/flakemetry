import { Readable } from 'node:stream'

import { type ExportFailure, gzipExport } from '@flakemetry/queries'

/**
 * The generator yields NDJSON a line at a time and the browser wants a web stream, so the
 * bytes pass through gzip without ever being collected: an export large enough to matter
 * is one the dashboard must not hold in memory to send.
 */
export const gzippedExportBody = (
  lines: AsyncIterable<string>,
  onFailure: (failure: ExportFailure) => Promise<void>,
): ReadableStream => Readable.toWeb(gzipExport(lines, onFailure)) as ReadableStream
