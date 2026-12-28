---
'@flakemetry/cli': patch
---

`flakemetry run` gives the wrapped command its arguments unchanged. Before, `flakemetry run -- npm test -- --grep login` tried to start `--grep` and ended with 127, and `flakemetry run npm test -- --grep login` lost the `--`. An empty argument was lost too.

`flakemetry run` passes SIGTERM, SIGINT and SIGHUP on to the command, waits for it, uploads the results it wrote and exits with 143, 130 or 129. Before, a cancelled CI job left the tests running on their own, and their results were not uploaded. A command that is still running after 10 seconds is killed.

`flakemetry gate`, `flaky` and `quarantine` wait 30 seconds for an answer, and `gate` stops asking after three requests without one. Before, a server that accepted the connection and never answered held the job for up to 50 minutes. An endpoint without `https://` gives one line that says so instead of a stack trace, and `gate` then exits `0` unless `--fail-on-error` is set.

`flakemetry flaky` and `quarantine` exit `1` when the answer does not come from Flakemetry, such as the login page of a proxy. Before, they said "No flaky tests." and "handed back to the scorer".
