export const config = {
  runner: 'local',
  hostname: '127.0.0.1',
  port: Number(process.env.WEBDRIVER_PORT),
  path: '/',
  specs: ['./wdio/*.spec.mjs'],
  capabilities: [{ browserName: 'chrome' }],
  framework: 'mocha',
  reporters: process.env.FLAKEMETRY_ENDPOINT ? ['@flakemetry/wdio-reporter'] : [],
  logLevel: 'error',
}
