---
'@flakemetry/cli': minor
---

`flakemetry gate` asks `GET /v1/runs/gate` for the verdict of a commit against a base branch, the one the gate action reads, so a pipeline outside GitHub Actions can fail a build on a new failure. It exits `1` when the gate blocks and `0` when it passes. `--commit` falls back to `FLAKEMETRY_COMMIT_SHA` and then to the commit the detected CI provider names, `--base` to `FLAKEMETRY_BASE_BRANCH`, and `--strictness` (`off`, `new` or `any`, default `new`) is checked before any request. While the run is not processed it asks again, up to `--retries` times (default 10), 3 seconds apart. `--markdown` prints the comment the server rendered and `--json` the gate object. Without a verdict (no endpoint or token, no commit or base branch, a run not processed in time, a refused token or a server error) it prints one line on stderr and exits `0`, or `1` with `--fail-on-error`.
