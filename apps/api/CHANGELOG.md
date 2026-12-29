# @flakemetry/api

## 0.7.0

### Minor Changes

- 6ba4293: The Helm chart, now 0.1.9, runs its pods with a read-only root file system and the seccomp profile `RuntimeDefault`, so they fit a namespace that enforces the `restricted` Pod Security Standard. `/tmp` and the caches of the dashboard are `emptyDir` volumes. If a plugin of yours writes somewhere else, set `securityContext.readOnlyRootFilesystem: false`. An upgrade with `--reuse-values` keeps the old security settings.
  
  `api`, `worker` and `web` no longer get the token of their service account, because Flakemetry does not call the Kubernetes API. An IAM role on the service account works as before. If a sidecar in these pods logs in with that token, as the one of Vault does, set `serviceAccount.automount: true` before you upgrade.
  
  The dashboard can write its image cache in the cluster. Before, that failed with `EACCES` in its log.
- 6ba4293: The api, the worker, the dashboard and the migrations run as user 1000 in their containers. Before, `docker compose` ran them as root. Nothing has to change in a stack without mounts of its own. If you mount plugins or a CA certificate, make them readable for that user, for example with `chmod -R a+rX plugins`.
  
  The images hold no npm, pnpm, yarn or corepack, and each is smaller, the one with the migrations by 34 MB. An older compose file or chart that migrates with `corepack pnpm exec prisma migrate deploy` still works with the new image, and the new files work with the older images. In a command of your own, run `node_modules/.bin/prisma` in place of `corepack pnpm exec prisma`.

### Patch Changes

- Updated dependencies [d108850]
  - @flakemetry/contracts@1.6.2
  - @flakemetry/db@0.0.11
  - @flakemetry/queries@0.1.6
  - @flakemetry/sdk@1.4.5
  - @flakemetry/plugin-host@0.0.16
  - @flakemetry/storage@0.0.20

## 0.6.2

### Patch Changes

- Updated dependencies [cc29e29]
- Updated dependencies [ec6cdc7]
  - @flakemetry/contracts@1.6.1
  - @flakemetry/sdk@1.4.4
  - @flakemetry/db@0.0.10
  - @flakemetry/queries@0.1.5
  - @flakemetry/plugin-host@0.0.15
  - @flakemetry/storage@0.0.19

## 0.6.1

### Patch Changes

- @flakemetry/db@0.0.9
  - @flakemetry/queries@0.1.4
  - @flakemetry/sdk@1.4.3

## 0.6.0

### Minor Changes

- 8b861a6: The containers of `deploy/compose` and of the quickstart keep at most five log files of 20 MB each. Before, there was no limit, and on a Docker with default settings the log of the api grew until the disk of the host was full. `FLAKEMETRY_LOG_MAX_SIZE` and `FLAKEMETRY_LOG_MAX_FILES` in `.env` change the limits.
  
  The next `docker compose up -d` recreates the containers, so their logs start empty. If your Docker sends logs to another driver by default, these files now go to `json-file`: set the driver under `logging` in a compose override file to keep yours.
- 34658b0: The Helm chart, now 0.1.8, starts with an `existingSecret` that has only `database-url` and `auth-secret`. Before, the pods waited in `CreateContainerConfigError` until the Secret had all seven keys, also the S3 keys next to an IAM role, the GitHub keys next to OIDC and the AI key next to Ollama. The keys are now listed in `values.yaml` and in the deploy guide.
  
  `ai.enabled` connects the worker to a model and no longer sets `FLAKEMETRY_AI_RCA=true`. Before, that variable won over the Policy page, so a project could not switch the analysis off. The analysis is still on by default, and a project that had switched it off on its Policy page stops being analysed with this upgrade. To force it for all projects, set `FLAKEMETRY_AI_RCA` in `worker.extraEnv` and `web.extraEnv`.
  
  `api`, `worker` and `web` have a PodDisruptionBudget when at least two replicas are guaranteed, so a node drain takes one pod of each at a time. An upgrade with `--reuse-values` keeps the old values and gets none. `nodeSelector`, `tolerations`, `affinity` and `topologySpreadConstraints` can be set for each of them, and the first three for the migration job.
  
  The example values leave the storage endpoints empty, as AWS S3 needs. Before, they signed uploads for `https://<bucket>.artifacts.<domain>/`, a host nobody had created. If you copied them for AWS, remove `storage.endpoint` and `storage.publicEndpoint`. For another store, set `storage.forcePathStyle: true`.
  
  Without `auth.url` the dashboard takes the address of the request, as `auth.trustHost` says. Before, the chart passed the empty value on, and sign-in failed with `UntrustedHost`.

### Patch Changes

- d9cb132: Exports over OTLP/gRPC are in the metric `flakemetry.http.server.duration`, so the ingestion SLOs and their alerts see them. Before, only requests over HTTP were, and an instance that takes its runs over gRPC could refuse every one of them without an alert.
  
  An export counts as a request to `/v1/traces` with the HTTP status its answer stands for, such as `503` for `UNAVAILABLE` and `401` for `UNAUTHENTICATED`, and has the attribute `transport` with the value `grpc`. The rules and the dashboard need no change.
- 8b861a6: The alert rules in `deploy/observability` page when no api has reported its metrics for 5 minutes, with the new alert `FlakemetryApiMetricsMissing`. Before, an api that was down altogether opened only the ticket `FlakemetryTelemetryMissing` after 10 minutes, because the error budget has no requests to count then. That ticket is now about the worker only.
  
  `FlakemetryWorkersStalled` pages 15 minutes after the last processed run, as the runbook says. Before, it took about 30.
  
  Load the new `rules/flakemetry.rules.yml` into your Prometheus to get both. The runbook also says how to probe `/health` from outside, for the case that the metrics go down together with the api.
- Updated dependencies [b88b288]
- Updated dependencies [bb64110]
- Updated dependencies [2cc90a2]
- Updated dependencies [ac035b6]
- Updated dependencies [118eef4]
  - @flakemetry/storage@0.0.18
  - @flakemetry/queries@0.1.3
  - @flakemetry/notify@0.2.1
  - @flakemetry/sdk@1.4.2
  - @flakemetry/db@0.0.8

## 0.5.1

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0
  - @flakemetry/db@0.0.7
  - @flakemetry/plugin-host@0.0.14
  - @flakemetry/queries@0.1.2
  - @flakemetry/sdk@1.4.1
  - @flakemetry/storage@0.0.17

## 0.5.0

### Minor Changes

- aa966e3: `flakemetry flaky` leaves out the tests that never failed and never needed a retry, as the flaky board does. In a new project they were most of the list. `--all` shows them too.
  
  `GET /v1/flaky` has a new parameter for it, `withSignalOnly=true`, which works before `limit`. Without it the answer is the same as before.
- 20364c9: The parameters of a test stand next to its title in the pull request comment, the comment of the quality gate, `flakemetry gate`, `flakemetry flaky`, `flakemetry discord`, the messages to chats and the issues of the tracker: `test_login · browser="firefox"`. Only a parameter called `variant` did, so when a parametrised test failed for two values there were two rows that looked the same.
  
  `params` is a new field of a test in `GET /v1/runs/summary`, `/v1/runs/gate`, `/v1/runs/{runId}`, `/v1/tests/{testIdentityId}` and `/v1/flaky`. `variant` stays.

### Patch Changes

- 97dbda2: `/openapi.json` is a valid OpenAPI 3.1 document. It had a `$defs` key at its root, which OpenAPI does not allow, so a client generator or an API gateway that checks the document first refused all of it. The shared schemas are in `components.schemas` now.
- Updated dependencies [dd131b0]
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/sdk@1.4.0
  - @flakemetry/contracts@1.5.0
  - @flakemetry/db@0.0.6
  - @flakemetry/queries@0.1.1
  - @flakemetry/plugin-host@0.0.13
  - @flakemetry/storage@0.0.16

## 0.4.1

### Patch Changes

- 9d105cf: The gate works for a base branch with any name Git allows, such as `feature/#12-login` or `release+1`. Until now the server refused such a name and the GitHub Action skipped the pull request with a green step. `GET /v1/runs/gate` answers 400 for a `strictness` it does not know instead of taking `new`, and the GitHub Action refuses it before it asks: with `strictness: Any` it used to pass commits that `any` blocks.
- 12a8432: A channel from `flakemetry.yml` stays the same channel when a run syncs it again. Before, every sync deleted the channels and made new ones, so a message that a channel should get once in six hours could come again after each run. When the shards of a run sync at the same time, a channel is no longer stored twice. When the server refuses the channels, its answer now says which one and why.
- 2120a2d: The pull request comment and the comment of the gate always fit in the 65,536 characters GitHub allows. Before, GitHub refused the comment when some 400 tests failed at once. A comment that is too long now leaves tests out and says how many, and the gate lists new failures first.
  
  The gate says what it found when it does not block. With `strictness: off` it said "Passed" and "no new failures" also when there were some. Now it says "Report only" with the numbers. With `strictness: any` the comment also counts the known flakes it blocks on.
- 3032555: A run whose date cannot be real no longer spoils the lists. Before, a run in the year 1, which some tools write when they do not know the time, had no row in the health of suites, and a run in 2090 stayed the first in the list of runs for good.
  
  - **Reports.** A JUnit or Allure report with a time before the year 2000 or more than one day ahead of now counts as a report without a time, so it is dated by its upload. `flakemetry import` passes such a date over and takes the next one it knows. Real old dates are kept, so old history can still be imported.
  - **API.** `POST /v1/ingest` and OTLP answer `400` for such a date, name the field or the span, and say to check the clock. A clock that is a few hours wrong is still accepted. A run that was accepted by an older version is still stored.
  - **Reporters.** A run from a device whose clock was not set gets its time from its end or from the moment of the upload, so it is not refused.
  
  `@flakemetry/contracts` has the check as `isRealDate`.
- 3032555: The API refuses what it cannot store. Parameters of a test and attributes of a step with more than 200 levels of objects and arrays inside each other get `400` with the path of the field. Before, they got `500`, or `202` and the run was lost. An OTLP trace id or span id of more than 128 characters gets `400` too, where it was `500` for a run that came in several exports. The limits are listed in the docs, under Usage and limits.
- 59c4c3c: An address or a request with a value nobody can use gets a normal answer instead of an error of the server. The Runs page shows the newest runs when its address holds a broken `cursor` or `branch`, and the sign-in page opens when `next` is in the address twice. The API answers `400` to text with a NUL character in the reason of a quarantine and in the channels of `flakemetry.yml`, and says in words which parameter is wrong.
  
  When the API does fail, for example because it cannot reach its database, the answer is `internal_error` with the id of the request, and the reason is in the log under that id. Before, the answer held the text of the database driver.
- Updated dependencies [9d105cf]
- Updated dependencies [9564ecc]
- Updated dependencies [12a8432]
- Updated dependencies [2120a2d]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [59c4c3c]
- Updated dependencies [6edec2d]
- Updated dependencies [f142d8a]
- Updated dependencies [e3598c9]
  - @flakemetry/contracts@1.4.0
  - @flakemetry/queries@0.1.0
  - @flakemetry/db@0.0.5
  - @flakemetry/sdk@1.3.2
  - @flakemetry/plugin-host@0.0.12
  - @flakemetry/storage@0.0.15

## 0.4.0

### Minor Changes

- ae0bff2: Notifications go to Microsoft Teams. Create a webhook with **Workflows** in the channel, then add a channel of kind **Microsoft Teams** on the Notifications page, or `kind: teams` in `flakemetry.yml`. Before, a Teams channel needed a relay of your own behind a signed webhook.
  
  - The message is a card with the event, its details and a button that opens the test or the suite. Test names and reasons are shown as they were written, so nothing in them turns into a link.
  - `kind: teams` in `flakemetry.yml` needs a server, a reporter and a CLI from this release. Older ones refuse the kind.

### Patch Changes

- 2ce9b07: `POST /v1/artifacts/presign` takes names of up to 1,024 characters. It answers `400` to a request with a longer one and says which artifact it was. Before, only the size of the whole request was limited.
  
  The reporters, the CLI and the GitHub Action ask with a short form of a longer name. The file is stored, and the test keeps the whole name. A stored file always had a short name, so the place of the files does not change.
  
  An older reporter that sends a longer name gets the `400` for that request. Its attachments are then not stored, and the results of the run still arrive.
- a092c95: `PUT /v1/codeowners` answers `400` with the reason when the file is not text in UTF-8, for example one that was saved as UTF-16. Before, it answered `500`. The stored file stays as it was.
- e94af02: `flakemetry run` starts commands with cross-spawn 8. On Windows a batch file, such as `npx.cmd`, no longer prints the commands it runs.
  
  The api takes the patched `@fastify/proxy-addr` 5.1.3. An IPv6 address with a zone in `FLAKEMETRY_TRUST_PROXY` trusts that zone only.
- 3dc2d2b: A failed export no longer stops the API. Before, when the database or the artifact store failed while `GET /v1/export` was being sent, the API process exited and every other request went with it. In the dashboard the same failure left a download that never ended.
  
  Now the connection is closed, so the download fails at once and the archive has no `summary` line. The history on the **Data** page shows the export as `failed` with the reason. An export that the client closed before its end is shown as `failed` too, and the server stops reading the project for it.
  
  Exports that an earlier version lost stay `running` in the history. Nothing says any more how they ended.
- 85575c7: The project export leaves out the address of a notification channel, which is a webhook URL or an email address. The other fields of the channel stay in the archive.
  
  The audit log is in the archive that an owner or an admin downloads from the dashboard. A member or a viewer gets the archive without it, and so does `GET /v1/export`, because a token has no role. This is the rule that the audit log page has.
  
  The first line of an archive names the datasets it has. Archives downloaded with an earlier version still have both.
- 2046cce: The quality gate and the pull request comment wait for the whole commit. Before, both took the first run they found. When one shard of two was processed and the other was still in the queue, the gate passed with `0 new failure(s)`, also when the second shard had a new failure.
  
  Now `GET /v1/runs/gate` and `GET /v1/runs/summary` say what of the commit is still to come: how many batches are in the queue, which shards of a sharded run have not arrived, and how many batches could not be processed. `flakemetry gate` and the two GitHub Actions ask again while something is to come, up to their `retries`. When something is still missing at the end, the gate is `incomplete` and not `passed`, the comment names what is missing, and the commit status is `pending`.
  
  `flakemetry gate` exits `0` on an incomplete gate, as it does when no run is found, and `1` with `--fail-on-error`. A failure that blocks exits `1` without the rest. A suite without shards waits only for its own results. An older CLI works with the new server as before, and the new CLI takes the first verdict of an older server.
  
  The shards of a run without a CI run id, such as one started on a laptop, are now read together. Before, only the last one counted.
  
  The new migration adds five empty columns and an index to `ingestion_job`. Batches that were in the queue before the upgrade are not counted.
- 9326063: The Helm chart, now 0.1.6, sends new secrets to the pods. Before, `helm upgrade` with a new value changed the Secret and left the pods running with the old one until something restarted them. Now each deployment carries a checksum of the Secret and of the database CA, so an upgrade replaces the pods when one of them changed. The first upgrade to this chart replaces them once. With `existingSecret` the chart cannot see the values, so restart the deployments yourself after you change it.
  
  The example values set the request size of ingress-nginx to 8 MiB, the limit of the api. Before, ingress-nginx refused every run over 1 MB with `413`, the reporter said that the upload was skipped, and the run was missing from the dashboard. If you copied the example, add `nginx.ingress.kubernetes.io/proxy-body-size: 8m` to `ingress.annotations` in your values. Runs that were refused are lost unless you upload their results again.
- 84fc65b: Screenshots and badge previews load in the dashboard. Before, the browser refused every image from an address without https, so on the stack from the quickstart a trace showed broken screenshots. Now the dashboard allows the addresses of the store and the API it is configured with. It reads `FLAKEMETRY_S3_PUBLIC_ENDPOINT`, or `FLAKEMETRY_S3_ENDPOINT` when that is not set, and `FLAKEMETRY_PUBLIC_API_URL` when it starts.
  
  Badge previews did not load with https either, because the API told browsers to show a badge only on its own address. A badge can now be shown on any site.
  
  The badge snippet links to `FLAKEMETRY_DASHBOARD_URL`, and to `AUTH_URL` when that is not set. Before, it linked to the API unless the API was on port 4000. Snippets already in a README keep the old link, so copy them again. Invitation links use the same address. Before, an invitation from a dashboard on plain http, such as `http://192.168.1.5:3000`, started with https and did not open.
  
  In a compose file of your own, pass `FLAKEMETRY_DASHBOARD_URL` to the `web` service too.
- 6136295: Tests from PHPUnit and `node --test` reports are known by the right name, and a PHPUnit failure by its assertion.
  
  - **Paths.** Both tools write absolute paths, so a test was another test on every machine with another folder. `flakemetry junit` and `flakemetry import` now take the folder they run in off the paths. `--root-dir` names another folder, such as the one in a container or on CI. `POST /v1/ingest/junit` cannot know the folder and stores the paths as you send them.
  - **Suites of `node --test`.** Older versions of Node, such as 22.22, write `classname="test"` for every case, so tests with one name in different suites shared a history. They now take the names of their suites, joined with dots as newer Node does.
  - **Two files of `node --test`.** A test outside any suite that failed in one file and passed in another was read as one test that passed on retry, and the run was stored as passed. They are now two results.
  - **PHPUnit messages.** The message was the name of the test, and the stack began with it, so failures with one cause each got a signature of their own. The message is now the assertion, such as `Failed asserting that 1 is identical to 0.`, and the stack begins there too.
  
  Tests stored with an absolute path keep their history: their next run is recognised as the same test in a new place. These start a new one: tests that were stored from several folders, tests with the same suite and name in two files of the same file name, and tests inside a suite of an older Node.
- 98a45e3: A run that cannot be stored is refused with the reason. Before, the API answered `202` for a test or a run longer than 24.8 days, the worker could not store it, and the run was lost without a word. The same happened with a number over 2,147,483,647 in `attempt`, `prNumber`, `shardIndex` or `shardTotal`, with a date outside the years 1 to 9999, and over OTLP with a contract version, a time or an integer that cannot be read. Now the answer is `400` and names the field or the span. A step with no name, which OpenTelemetry allows, no longer loses the run.
  
  `flakemetry junit`, `allure` and `xcresult` end a run when its tests ended, not when the report is uploaded. So a report from last month is stored with the right duration, where before it was lost. A report sent to `POST /v1/ingest/junit` and one read by `flakemetry import` got a duration of 0 ms, and now get one from their tests too. Runs that are already stored keep the duration they have.
  
  The reporters send a duration that cannot be stored as 0 ms, so one broken clock does not cost the run. `@flakemetry/contracts` has the limit as `MAX_DURATION_MS`.
- 967d549: More kinds of credentials are taken out of an error before it is stored, sent to a model or posted to Discord. Before, these stayed as they were: `AWS_SECRET_ACCESS_KEY=…`, OpenAI project keys, Slack tokens, fine-grained GitHub tokens, GitLab tokens, a password in a URL without a user, and `Authorization: Basic …`. Now they go, and so does the value of any name that ends in `SECRET`, `KEY`, `TOKEN` or `PASSWORD` and is followed by `=` or `:`. A quoted value goes as a whole, where before only its first word did.
  
  Less of the ordinary text is cut. `token: undefined` and `password: must be at least 8 characters` stay as they are now, and names such as `primaryKey` and `cacheKey` do not count.
  
  An error whose cleaned text changes gets a new signature once. Its next failure then starts a new group and may be analysed again. Errors that are already stored are not cleaned again.
  
  A very long word in an error no longer holds up the worker. Before, the time grew with the square of its length.
- fcc4345: Names of suites, tests and files appear in Slack exactly as they are written. Before, `&`, `<` and `>` in a name had the meaning they have in Slack, and a word that starts with `@` or `#` could become a mention or a link to a channel. Long texts are cut to fit the limits of Slack, which refuses a longer message as a whole.
  
  The same holds for Discord, for the comment on a pull request and for tracker issues. A test with a tag in its title, such as `@smoke logs in`, mentioned the GitHub or GitLab user of that name. Titles are now set as code there. An error that holds a Markdown code fence stays in one block of the issue.
  
  An open tracker issue gets the new text with its next update. Comments and messages that were already sent stay as they are.
- 7023af2: Both compose files run the bundled object store from `pgsty/silo` `RELEASE.2026-12-07T07-00-00Z`. Before, they ran `pgsty/minio` of 2026-08-04, which is the last release under that name and misses the security fixes since then. The new image opens the volume of the old one as it is. The README of `deploy/compose` has the upgrade steps and the way back.
  
  `FLAKEMETRY_S3_ENDPOINT` and `FLAKEMETRY_S3_PUBLIC_ENDPOINT` now work in `deploy/compose`. Before, the file set both from `ARTIFACTS_DOMAIN` and ignored the values in `.env`. `ARTIFACTS_DOMAIN` is still the default. With a store of your own, set `FLAKEMETRY_S3_ACCESS_KEY_ID` and `FLAKEMETRY_S3_SECRET_ACCESS_KEY` too, and `FLAKEMETRY_BUNDLED_STORE=0` to leave the bundled one out.
  
  Check `.env` before you upgrade. If `FLAKEMETRY_S3_ENDPOINT` has been there without effect, the services start to use that store now. The files uploaded so far are in the bundled one, and nothing copies them.
- 07205ae: A private key in an error is taken out before the error is stored, sent to a model or posted to a chat: PKCS #8, RSA, EC, OpenSSH and PGP keys, in plain text and in JSON, also when the text was cut off before the key ends. Public keys and certificates stay.
- cf06e38: Notifications and tracker issues link to the dashboard out of the box. The Helm chart passes `auth.url` to the worker and the dashboard, and `deploy/compose` passes `WEB_DOMAIN`. Before, the messages had no link until `FLAKEMETRY_DASHBOARD_URL` was set by hand.
  
  With the Helm chart, the Badges page prints the address of the api from `ingress.api.host`. Before, it printed `http://localhost:4000`. The new values `publicUrls.dashboard` and `publicUrls.api` name other addresses. A variable that you already set through `extraEnv` or `.env` wins.
- 3dc2d2b: The read API takes each query parameter by the type that its contract gives it. Before, every value that looked like a number or like `true` was turned into one first, so `?branch=2024` and `?owner=true` got `400`, and `?since=2024` meant two seconds after the start of 1970. `since` and `until` take ISO timestamps, as documented; milliseconds no longer work. A parameter that is given twice gets `400` instead of `500`.
  
  An id of a run, a test or an execution that is not a UUID gets `404`. Before, it got `500`, or `400` for a test.
  
  Every `429` has a `Retry-After` header. Before, the read API, the tRPC API and the badges left it out.
  
  `/openapi.json` and the API reference list the parameters of each endpoint with their types. `@flakemetry/contracts` exports `restParameters`, which both are made from.
- df022e7: A backup taken before an upgrade restores after it. Before, `deploy/backup/restore.sh` failed when the new release had added a table that refers to an older one, and it left the api, the worker and the dashboard stopped. Now it loads the dump into a new database, runs the migrations of the installed version there, and only then puts it in place of the current one. When a step fails, the database stays as it was and the services start again. The disk of Postgres needs room for both databases while it runs.
  
  `deploy/backup/backup.sh` keeps a dump only when it is complete and `pg_restore` can read it to its end. Before, the file of a failed backup stayed and pushed a good dump out of the rotation. `FLAKEMETRY_BACKUP_KEEP` must be 1 or more now, because 0 deleted the new dump too. Files that failed backups left behind still count as dumps: the runbook has a command that finds them.
  
  The cron line in the runbook now names the `deploy/compose` stack. If you copied the old line on such a host, it looked for the quickstart stack and made no backup, so compare yours with the new one.
- b720e38: A retry sent over OTLP points at the attempt it repeats. Before, when tests ran in parallel, it could be stored as a retry of another test, because the server read the place of the attempt in the order the tests started and the reporter counted it in the order they ended.
  
  The reporters now send the place of every test in the run as `test.index`. The server also finds the right attempt for reporters that are already installed and do not send it, so updating the server alone is enough. Links that are already stored wrong stay as they are. No score and no page reads them, only the export does.
- 38098f9: A basic login is taken out of an error also when the word `basic` stands before it twice, as in `password: basic Basic dXNlcjpwYXNz`. An error that is read back from the database and scrubbed again stays as it is, so it keeps its signature.
- 967d549: A run with a NUL character or half of a surrogate pair in it is stored. Tests of binary formats print such characters. Before, Postgres refused the whole run: `/v1/ingest` and `/v1/traces` answered `500`, also to every retry, and the run never arrived. Now each of these characters is stored as `�`, in errors, titles, parameters, attributes and everywhere else in the run.
  
  Runs that were refused before are not on the server. Report them again to have them.
- Updated dependencies [2ce9b07]
- Updated dependencies [a092c95]
- Updated dependencies [6136295]
- Updated dependencies [98a45e3]
- Updated dependencies [6cbe4c3]
- Updated dependencies [98a45e3]
- Updated dependencies [ca5aa7c]
- Updated dependencies [3dc2d2b]
- Updated dependencies [b720e38]
- Updated dependencies [ae0bff2]
- Updated dependencies [5207e32]
- Updated dependencies [b720e38]
  - @flakemetry/contracts@1.3.0
  - @flakemetry/sdk@1.3.1
  - @flakemetry/queries@0.0.15
  - @flakemetry/db@0.0.4
  - @flakemetry/plugin-host@0.0.11
  - @flakemetry/storage@0.0.14

## 0.3.4

### Patch Changes

- dd6d7b2: `POST /v1/artifacts/presign` never gives two artifacts of one request the same object, also when a reporter from before this release asks for one name twice. The answer still has the names as they were asked for. Runs whose idempotency keys differ only past 120 characters, or in characters that are not safe in a path, no longer share a place in the store.
- e4eb87d: A run sent over OTLP keeps the status its `test.run` span carries. `OK` is passed and `ERROR` is failed, whatever the test cases say, so a run that a retry rescued is no longer stored as failed. A run span with no status still takes it from the cases.
- Updated dependencies [dd6d7b2]
- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [e4eb87d]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/sdk@1.3.0
  - @flakemetry/db@0.0.3
  - @flakemetry/plugin-host@0.0.10
  - @flakemetry/queries@0.0.14
  - @flakemetry/storage@0.0.13

## 0.3.3

### Patch Changes

- 4e997e7: `POST /v1/ingest/junit` checks the report before it answers, so a `202` means the worker can store it. What cannot be stored gets `400` with the list of `issues`. A report of more than 5,000 executions is stored in parts of one CI run, as `flakemetry junit` sends it.
- Updated dependencies [5e69149]
- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/sdk@1.2.0
  - @flakemetry/contracts@1.1.0
  - @flakemetry/db@0.0.2
  - @flakemetry/plugin-host@0.0.9
  - @flakemetry/queries@0.0.13
  - @flakemetry/storage@0.0.12

## 0.3.2

### Patch Changes

- @flakemetry/db@0.0.1
  - @flakemetry/queries@0.0.12

## 0.3.1

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/plugin-host@0.0.8
  - @flakemetry/queries@0.0.11
  - @flakemetry/storage@0.0.11

## 0.3.0

### Minor Changes

- bffa17f: `flakemetry flaky --quarantined` asks the server for quarantined tests only, so `--limit` counts quarantined tests instead of cutting the board first and filtering what is left. `flakyBoardInputSchema` takes an optional `quarantinedOnly`, which `/v1/flaky` reads as a query parameter and which wins over `includeQuarantined=false`. Against a server older than this the CLI still filters the page it gets, as before. Each row of the table now ends with the test's id, the one `flakemetry quarantine` takes, and an empty `--quarantined` list says "No quarantined tests.". `--json` output is unchanged.
- 8c32aa8: `GET /v1/token` tells a token which scopes it carries, as `{ scopes }` and nothing else. Any valid token may call it, so it answers `401` or `429` but never `403`, and a token with no stored scopes gets `["ingest"]`, the rule every other route already applies. `REST_ENDPOINTS` lists it as the first `any-token` endpoint, which now reads "any project token, whatever its scopes". `flakemetry doctor` asks it and prints one check per scope instead of guessing from one query: a missing `ingest` or `read` scope is a warning that uploads or queries will be refused, and a missing `quarantine` scope is not a warning, since only `flakemetry quarantine` needs it. A read-only or quarantine-only token is no longer told that uploads will work. Against a server without the endpoint `doctor` falls back to the query it made before, whose warning now says the server cannot tell whether uploads are allowed. A rejected token still exits `1`, and a missing scope still exits `0`.
- 08de3ca: The API serves OTLP over gRPC, `opentelemetry.proto.collector.trace.v1.TraceService/Export`, on its own port when `FLAKEMETRY_OTLP_GRPC_PORT` is set, `4317` by convention, so an OpenTelemetry Collector's `otlp` exporter and an SDK set to `OTEL_EXPORTER_OTLP_PROTOCOL=grpc` can send without an `otlphttp` exporter in between. It is off unless set. An export is decoded by the same protobuf decoder as `application/x-protobuf` on `/v1/traces` and handed to the same code, so a run, whole or split across exports, is stored the same whichever transport carried it. The token comes from `authorization` metadata. The answers are the codes the OTLP specification gives: `UNAUTHENTICATED`, `PERMISSION_DENIED`, `INVALID_ARGUMENT`, `RESOURCE_EXHAUSTED` with `RetryInfo` for the rate limits, `UNAVAILABLE` with `RetryInfo` for backpressure, and a partial success as over HTTP. The per-address limits, read by the same `FLAKEMETRY_TRUST_PROXY` rule from `x-forwarded-for` metadata, and the per-project limit share their counters with HTTP. A message is bounded by the body limit as received and while it inflates. The process shuts both listeners down on `SIGTERM`, letting exports in flight finish.

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/plugin-host@0.0.7
  - @flakemetry/queries@0.0.10
  - @flakemetry/storage@0.0.10

## 0.2.0

### Minor Changes

- 47937b0: A run that an OpenTelemetry SDK exports in several requests is stored whole. `POST /v1/traces` used to treat each request as a run: one without the `test.run` span was refused with `400`, and the one carrying it was stored with only its own cases. The API now holds spans by project and trace id, answers each export with `200`, and drops a span id it already holds, so a retried export adds nothing. The worker assembles a trace into one batch once its `test.run` span has arrived and either it has the spans the run span declares in `flakemetry.trace.span_count` or 15 seconds have passed, and processes it as it would a single export. A span that arrives after that is refused in the OTLP partial success with the reason, and a trace whose run span never arrives is expired 6 hours after its last span. The runs page lists both, beside the batches that failed every retry. `FLAKEMETRY_OTLP_GRACE_MS` and `FLAKEMETRY_OTLP_EXPIRY_MS` set the two times on the worker, and `FLAKEMETRY_MAX_STAGED_SPANS` bounds the spans the API holds, answering `503` with `Retry-After` past it.

### Patch Changes

- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0
  - @flakemetry/plugin-host@0.0.6
  - @flakemetry/queries@0.0.9
  - @flakemetry/storage@0.0.9

## 0.1.0

### Minor Changes

- 9b59216: `POST /v1/traces` takes OTLP/HTTP as binary protobuf (`application/x-protobuf`) as well as JSON, with or without gzip, so the `http/protobuf` default of most OpenTelemetry SDKs and of the collector's `otlphttp` exporter works without changing its encoding. Both encodings map to the same run batch. A protobuf request is answered in protobuf, with a `google.rpc.Status` when it fails. Any other content type gets `415` naming the two it takes, and so does a content encoding other than gzip. A request that carries no spans is answered with success and stores nothing. A gzip body that inflates past the limits is refused with `413`, and one that inflates past the 16 MB ceiling no longer stops the API process.
- 9b5fce1: A run has a page of its own in the dashboard, and `GET /v1/runs/{id}` returns what that page needs. A run carries `ciRunId`, `shardIndex` and `shardTotal`, and `ciRunUrl`, a link to its GitHub Actions run when the project has a GitHub repository. Each execution carries `startedAt`, `hasSpans`, and `setAside`, which is `mass` or `shared` when scoring leaves the failure out of its test's score. A run's `counts` are now the counts the run stored when it was ingested, the same numbers `GET /v1/runs` lists, so the two agree after retention has removed some of its executions. `@flakemetry/core` exports `SET_ASIDE_REASON`, the code and wording of each reason a failure is set aside.

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/plugin-host@0.0.5
  - @flakemetry/queries@0.0.8
  - @flakemetry/storage@0.0.8

## 0.0.7

### Patch Changes

- 5d5715a: A request with a missing or wrong token no longer reaches the database without a limit. An address that has had 100 requests refused with `401` in a minute is refused with `429` and `Retry-After` until that minute is over, before its token is looked up. Every address also has a ceiling of 10,000 requests a minute on the authenticated routes. `/health`, the badges and `/openapi.json` are outside both. `FLAKEMETRY_TRUST_PROXY` tells the API which proxies to believe about the client's address: `deploy/compose` sets it for Caddy and the Helm chart sets it through `api.trustProxy`. A malformed value, including a hop count, stops the API at startup.
- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/plugin-host@0.0.4
  - @flakemetry/queries@0.0.7
  - @flakemetry/storage@0.0.7

## 0.0.6

### Patch Changes

- Updated dependencies [cd650e8]
- Updated dependencies [a39cda2]
- Updated dependencies [52c2efa]
- Updated dependencies [be44ef1]
- Updated dependencies [29227ef]
- Updated dependencies [2621169]
- Updated dependencies [e537939]
- Updated dependencies [3b96511]
- Updated dependencies [d067b41]
- Updated dependencies [8266a7b]
  - @flakemetry/contracts@0.5.0
  - @flakemetry/plugin-host@0.0.3
  - @flakemetry/queries@0.0.6
  - @flakemetry/storage@0.0.6

## 0.0.5

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/plugin-host@0.0.2
  - @flakemetry/queries@0.0.5
  - @flakemetry/storage@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [63cd348]
- Updated dependencies [49cb6b1]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/plugin-host@0.0.1
  - @flakemetry/queries@0.0.4
  - @flakemetry/storage@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/queries@0.0.3
  - @flakemetry/storage@0.0.3

## 0.0.2

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/queries@0.0.2
  - @flakemetry/storage@0.0.2

## 0.0.1

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
  - @flakemetry/queries@0.0.1
