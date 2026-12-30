import { fileURLToPath } from 'node:url'

import { build } from 'vite'

const NAME = 'virtual:report-page'
const RESOLVED = `\0${NAME}`
const ENTRY = fileURLToPath(new URL('./src/page/main.ts', import.meta.url))

const bundlePage = async () => {
  const { output } = [
    await build({
      configFile: false,
      envDir: false,
      publicDir: false,
      logLevel: 'warn',
      build: {
        write: false,
        minify: true,
        target: 'es2022',
        cssTarget: ['chrome123', 'firefox120', 'safari17.5'],
        cssMinify: 'esbuild',
        lib: { entry: ENTRY, formats: ['iife'], name: 'report', cssFileName: 'page' },
      },
    }),
  ].flat()[0]
  const script = output.find((file) => file.type === 'chunk').code.trim()
  const style = String(output.find((file) => file.fileName.endsWith('.css')).source).trim()
  if (/<\/(?:script|style)|<!--/i.test(`${script}${style}`)) {
    throw new Error('the page of the report holds a tag that would end its script or its style')
  }
  return { script, style }
}

export const reportPage = () => {
  let page
  return {
    name: 'report-page',
    resolveId: (id) => (id === NAME ? RESOLVED : null),
    load: async (id) => {
      if (id !== RESOLVED) return null
      page ??= bundlePage()
      const { script, style } = await page
      return `export const script = ${JSON.stringify(script)}\nexport const style = ${JSON.stringify(style)}\n`
    },
  }
}
