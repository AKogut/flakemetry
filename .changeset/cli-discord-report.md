---
'@flakemetry/cli': minor
---

`flakemetry discord` reads the result files of one run and posts one message about it to Discord, with no Flakemetry server. It takes the files the reporters write, JUnit XML and the output of `xcresulttool get test-results tests`, as arguments or as `--suite "<name>=<file, folder or glob>"`, which can be repeated. The message has a line per suite, the failed tests grouped by the first line of their error, the flaky tests, and links to the run, the commit and, with `--history-url`, the history. A suite with no results turns it red. Test names and errors are scrubbed of secrets and personal data, and nothing in the message can ping anyone. The webhook comes only from `FLAKEMETRY_DISCORD_WEBHOOK`; without it the command prints one line and exits `0`. `--only-failures` posts only when something needs a look, `--dry-run` prints the message and sends nothing, and `--fail-on-error` exits `1` when the message could not be sent.
