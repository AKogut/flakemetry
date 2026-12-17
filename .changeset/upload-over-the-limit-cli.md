---
'@flakemetry/cli': patch
---

`flakemetry upload`, `junit`, `allure`, `xcresult` and `import` send a run of more than 5,000 executions in parts of one CI run instead of refusing it, and `flakemetry discord` reads such a results file. For `junit`, `allure` and `xcresult` a commit that is not a SHA counts as missing, with one line on stderr, and no longer stops the upload.
