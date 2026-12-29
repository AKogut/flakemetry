---
'@flakemetry/jest-reporter': patch
'@flakemetry/html-reporter': patch
---

The README names the Jest config `jest.config.mjs`. The example uses `export default`, which Jest refuses in a `jest.config.js` of a CommonJS package.
