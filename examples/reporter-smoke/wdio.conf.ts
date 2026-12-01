const headless = ['--headless=new', '--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage']

export const config = {
  runner: 'local',
  specs: ['./suites/wdio/**/*.spec.ts'],
  maxInstances: 2,
  capabilities: [
    {
      browserName: 'chrome',
      'goog:chromeOptions': { args: [...headless, '--window-size=1280,800'] },
    },
    {
      browserName: 'chrome',
      'flakemetry:variant': 'narrow',
      'goog:chromeOptions': { args: [...headless, '--window-size=390,844'] },
    },
  ],
  framework: 'mocha',
  mochaOpts: { timeout: 60_000 },
  reporters: ['spec', '@flakemetry/wdio-reporter'],
  logLevel: 'warn',
}
