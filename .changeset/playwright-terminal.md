---
'@flakemetry/playwright-reporter': patch
---

A Playwright config that names only this reporter prints the results in the terminal. Before, Playwright took the reporter for one that prints them itself, so a failing run, a file that does not load and "No tests found" ended with exit code 1 and not a word.
