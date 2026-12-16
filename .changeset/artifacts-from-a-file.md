---
'@flakemetry/sdk': minor
'@flakemetry/cli': minor
---

`flakemetry upload` and `flakemetry run` send the screenshots, videos and traces a results file names, and not only the results. The file now records the directory its artifact paths start from, and the artifacts a reporter has already sent. A run with more than 200 artifacts is sent in several requests instead of losing all of them, a file that cannot be sent no longer stops the others, and a run sent with the `json` transport keeps the link to its artifacts.
