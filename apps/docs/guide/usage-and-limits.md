# Usage and limits

Flakemetry costs money in two places: model tokens for root-cause analysis, and storage. Both can be seen and capped per project.

## Where to look

- **Usage** (`/usage`, linked from the project list as *usage and limits*) is the operator's view. It shows every project in the workspaces you own or administer, with today's AI tokens, stored executions, rollup rows and artifact storage, each against its cap. A figure over its cap is shown in red.
- **Settings → Data** shows the same figures for one project, along with its retention windows and the export.

## What one run may carry

| Limit | Value | What happens past it |
| --- | --- | --- |
| One request, counted after decompression | 8 MB | The server answers `413`. The reporters and the CLI [cut a larger run](/guide/reporters#large-runs) into several requests |
| The time one request takes to arrive | 2 minutes | The server ends it, over HTTP with `408`. The reporters and the CLI give up earlier, after 30 seconds |
| Executions in one stored run | 5,000 | A longer run from a reporter, the CLI, a JUnit report or an OpenTelemetry exporter is stored in parts that share one CI run. One test may have at most 5,000 attempts in a run. A longer batch sent to `/v1/ingest` directly is answered `400` |
| Spans in one OpenTelemetry trace | 100,000 | The reporters and the CLI store a larger run in parts. From any other exporter the spans past the limit are refused |
| Steps kept for one test | 500 | The rest are left out, the deepest first |
| The name of a test, its suite and its file | 1,000 bytes each | A longer name is stored cut, with `…` and eight characters that tell it from others with the same start. The history of the test is not affected |
| The branch and the id of the CI run | 1,000 bytes each | A longer one is stored cut in the same way. The shards of the run stay together, and a filter by the whole branch finds it |
| The duration of a run or of one test | 2,147,483,647 ms, about 24.8 days | The server answers `400` and names the field. A reporter sends 0 ms for such a test, and for such a run the time of its tests together |
| The start of a run or of one test | From the year 2000 to one day ahead of the server's clock | The server answers `400` and names the field. A clock that is a few hours wrong is accepted. The reporters send the start of the run or the current time instead, and a [JUnit](/guide/junit#how-cases-are-mapped) or Allure report with such a date counts as one without a date |
| The end of a run | From the year 2000, and at most the longest duration after the start | The server answers `400` and names the field |
| Objects and arrays inside each other in the parameters of a test or the attributes of a step | 200 levels | The server answers `400` and names the field |
| The trace id and the span id of an OpenTelemetry span | 128 characters each | The server answers `400` and names the span. OpenTelemetry itself uses 32 and 16 |
| One word in an error, when similar errors are grouped | 1,000 bytes | The word is compared cut in the same way as a name. The error itself is stored whole |
| One artifact | 50 MB | The file is not uploaded, and the reporter says how many were not |
| The name of an artifact in an upload request | 1,024 characters | The server answers `400` with the reason. The reporters, the CLI and the GitHub Action ask with a short form of a longer name, so the file is stored and the test keeps the whole name |

## How storage is tiered

| Tier | What it holds | Kept |
| --- | --- | --- |
| Raw executions (hot) | One row per test execution: status, duration, error, spans | For the retention window, and within the execution cap |
| Daily rollups (cold) | One row per test, per suite and per project per day | Kept when raw executions are pruned and when tests are merged or split, so trends and history survive |
| Artifacts | Screenshots, videos and traces in object storage | For the artifact retention window, and within the artifact cap |
| Ingestion queue | Each report as it arrived, with its errors | Until the run is processed. [A run that failed five times](/reference/data-governance#the-ingestion-queue) keeps its report for up to 30 days |

Trends, suite health and the cost-of-flakiness panel read the rollups, so trimming raw executions does not erase a project's history. A run that arrives for a day that is already trimmed adds to the rollups of that day. Flaky scores are recomputed from the raw executions that remain, so a very low execution cap also shortens the history a score rests on. Keep the cap well above what one run times the policy's minimum samples produces.

## Caps

| Policy field | Environment variable | Effect |
| --- | --- | --- |
| Daily LLM token budget | `FLAKEMETRY_AI_DAILY_TOKEN_BUDGET` | Root-cause analysis pauses for the rest of the UTC day once it is spent, or once the next request needs more than what is left. Every answer counts, also one that cannot be read. A request larger than the whole budget is [never sent](/concepts/ai-rca#budget-gated-and-provider-agnostic). `0` turns analysis off. The `ai_budget_spent` notification says so when it happens |
| Most executions to keep | `FLAKEMETRY_STORAGE_MAX_EXECUTIONS` | The worker deletes the oldest raw executions beyond the cap. `0` means no cap |
| Most artifact storage (MB) | `FLAKEMETRY_STORAGE_MAX_ARTIFACT_MB` | The worker deletes the oldest artifacts beyond the cap. `0` means no cap |

Set a cap per project under **Settings → Policy**, or for every project with the environment variable. The environment wins, and the Policy page shows which source is in effect. Storage caps are enforced by the worker's retention sweep, which runs when the worker starts and every six hours after that. They sit alongside the retention windows (`FLAKEMETRY_EXECUTION_RETENTION_DAYS` and friends): data goes when it is older than the window **or** beyond the cap, whichever comes first. The artifact cap looks only at age and size, so it can delete a screenshot whose execution is still there.
