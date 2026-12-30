# @flakemetry/worker

## 0.3.6

### Patch Changes

- Updated dependencies [d108850]
- Updated dependencies [d108850]
- Updated dependencies [d7b23f0]
  - @flakemetry/core@1.6.0
  - @flakemetry/contracts@1.6.2
  - @flakemetry/ai@0.0.21
  - @flakemetry/db@0.0.11
  - @flakemetry/queries@0.1.6
  - @flakemetry/sdk@1.4.5
  - @flakemetry/plugin-host@0.0.16
  - @flakemetry/storage@0.0.20

## 0.3.5

### Patch Changes

- Updated dependencies [76c2eb1]
- Updated dependencies [cc29e29]
- Updated dependencies [fe71b95]
- Updated dependencies [ec6cdc7]
  - @flakemetry/core@1.5.1
  - @flakemetry/contracts@1.6.1
  - @flakemetry/sdk@1.4.4
  - @flakemetry/ai@0.0.20
  - @flakemetry/db@0.0.10
  - @flakemetry/queries@0.1.5
  - @flakemetry/plugin-host@0.0.15
  - @flakemetry/storage@0.0.19

## 0.3.4

### Patch Changes

- Updated dependencies [575117f]
  - @flakemetry/core@1.5.0
  - @flakemetry/ai@0.0.19
  - @flakemetry/db@0.0.9
  - @flakemetry/queries@0.1.4

## 0.3.3

### Patch Changes

- b88b288: Artifact storage no longer trusts a silent or partial answer. A request to a store that never answers ends after a minute instead of holding the retention and erasure sweeps forever, an object the store refused to delete is reported and not counted as deleted, and upload links no longer carry the checksum of an empty body. An artifact uploaded through a link issued just before an erasure is removed as well.
- bb64110: Merging two tests, splitting one or undoing a merge works while a worker stores a long run with the same tests. Such a change gave up after 5 seconds and showed an error page. Now it waits for the worker. A move of the test that the worker recorded in the meantime is kept. It was lost before, so the next run could make a new test of it.
  
  Two workers that meet the same new error at the same moment both finish. One of the two jobs failed and was tried again, and an empty error cluster was left behind.
  
  A test with a very long name or suite gets its tracker issue. The title was longer than GitHub and GitLab accept, so the issue was refused every hour, and 20 such tests kept all others of the project from getting theirs. The title is now cut to 255 characters and keeps the parameters.
- eb43bb7: A worker that is told to stop takes no new job. Before, it went on to the end of its batch, up to five jobs, and after 15 seconds the one at work was cut off. That job then waited five minutes and lost one of its five attempts. This happened on every rollout during a backlog.
  
  It also waits, within the same 15 seconds, for the notifications that are on their way. Before, a message about a new flaky test could be lost for good when the worker stopped right after the run.
- Updated dependencies [b88b288]
- Updated dependencies [bb64110]
- Updated dependencies [2cc90a2]
- Updated dependencies [118eef4]
  - @flakemetry/storage@0.0.18
  - @flakemetry/queries@0.1.3
  - @flakemetry/notify@0.2.1
  - @flakemetry/db@0.0.8

## 0.3.2

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0
  - @flakemetry/core@1.4.0
  - @flakemetry/ai@0.0.18
  - @flakemetry/db@0.0.7
  - @flakemetry/plugin-host@0.0.14
  - @flakemetry/queries@0.1.2
  - @flakemetry/storage@0.0.17

## 0.3.1

### Patch Changes

- e4a724e: A failure whose message holds an id in hexadecimal is one error group. The identity of a Java object (`com.app.User@1a2b3c4`), an id of MongoDB, the SHA of a commit, a trace id and a UUID without dashes made a new group on each run, and each new group was one more root-cause analysis to pay for. They count as one placeholder now, as numbers do. A stored group moves to its new signature when the failure comes again, with its count, its cluster and its analysis.
- 20364c9: The parameters of a test stand next to its title in the pull request comment, the comment of the quality gate, `flakemetry gate`, `flakemetry flaky`, `flakemetry discord`, the messages to chats and the issues of the tracker: `test_login · browser="firefox"`. Only a parameter called `variant` did, so when a parametrised test failed for two values there were two rows that looked the same.
  
  `params` is a new field of a test in `GET /v1/runs/summary`, `/v1/runs/gate`, `/v1/runs/{runId}`, `/v1/tests/{testIdentityId}` and `/v1/flaky`. `variant` stays.
- Updated dependencies [e4a724e]
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/core@1.3.2
  - @flakemetry/contracts@1.5.0
  - @flakemetry/ai@0.0.17
  - @flakemetry/db@0.0.6
  - @flakemetry/queries@0.1.1
  - @flakemetry/plugin-host@0.0.13
  - @flakemetry/storage@0.0.16

## 0.3.0

### Minor Changes

- 12a8432: The page Notifications shows whether a channel works. Before, a channel with a wrong address or without mail settings looked like one that works, and only the log of the worker knew.
  
  - **Send test.** An owner or an admin can send a test message to any channel and sees within seconds whether it arrived. The worker sends it, so it takes the same way as a real message. The limit is one test in ten seconds for a channel, and each one is in the audit log.
  - **State.** For each channel the page shows when a message was last delivered, and that the last one failed. Owners and admins also see why, for example `the server answered 404` or `no SMTP settings on the worker`. No address and no secret is in it.
  - **Signed webhooks.** A test is a signed delivery with the event `channel_test`. A receiver that acts on every event it gets should skip this one.
  
  Update the worker together with the dashboard. An older worker does not know about tests, and the page then says that no worker took the test.

### Patch Changes

- 07ddd69: The suggested cause in a tracker issue is shown as plain text, in a block like the error above it. A user, an issue or a link that the model names there stays text. An open issue gets the new form with its next update.
- a2191fd: A slow notification channel no longer holds up the others. The worker sent a message to one channel after another, so a mail server that took the connection and then went silent kept the Slack or Teams message of the same event back for up to ten minutes. Now every channel gets the message at the same time, and the worker gives a mail server a minute at most between two answers. A line about a failed message in the log of the worker starts with `notify:` once, not twice.
- 3032555: A run whose date cannot be real no longer spoils the lists. Before, a run in the year 1, which some tools write when they do not know the time, had no row in the health of suites, and a run in 2090 stayed the first in the list of runs for good.
  
  - **Reports.** A JUnit or Allure report with a time before the year 2000 or more than one day ahead of now counts as a report without a time, so it is dated by its upload. `flakemetry import` passes such a date over and takes the next one it knows. Real old dates are kept, so old history can still be imported.
  - **API.** `POST /v1/ingest` and OTLP answer `400` for such a date, name the field or the span, and say to check the clock. A clock that is a few hours wrong is still accepted. A run that was accepted by an older version is still stored.
  - **Reporters.** A run from a device whose clock was not set gets its time from its end or from the moment of the upload, so it is not refused.
  
  `@flakemetry/contracts` has the check as `isRealDate`.
- 3032555: A run with a very long branch or CI run id is stored. Before, the API answered `202`, the database could not index the text, and the run was lost after five attempts. Now a branch or a CI run id of more than 1,000 bytes is stored cut, with `…` and eight characters that tell it from others with the same start, as the name of a test is. The shards of the run stay together, and the filter by branch, the summary of a commit and the gate find it by the whole text.
  
  An error with one word of several thousand letters, or with several megabytes of hexadecimal digits, is grouped with similar errors like any other. Before, its run had no error groups, analysis and alerts.
- 6edec2d: A project or a workspace is erased by one worker at a time, however long it takes. An erasure that ran for more than fifteen minutes, or waited that long behind others, was started a second time next to the first, by another worker or by the same one. Then the two got in each other's way, and the record could show the wrong number of deleted rows or a failure. Now a worker takes one request at a time and shows every minute that it is still at work.
- Updated dependencies [9d105cf]
- Updated dependencies [9564ecc]
- Updated dependencies [a2191fd]
- Updated dependencies [12a8432]
- Updated dependencies [2120a2d]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [8c9d4ee]
- Updated dependencies [59c4c3c]
- Updated dependencies [6edec2d]
- Updated dependencies [f142d8a]
  - @flakemetry/contracts@1.4.0
  - @flakemetry/queries@0.1.0
  - @flakemetry/notify@0.2.0
  - @flakemetry/db@0.0.5
  - @flakemetry/core@1.3.1
  - @flakemetry/ai@0.0.16
  - @flakemetry/plugin-host@0.0.12
  - @flakemetry/storage@0.0.15

## 0.2.0

### Minor Changes

- e45bcff: Every notification names its project. Before, a message about a suite or about the AI budget did not say which project it was about, so a channel with several projects could not tell them apart. A signed webhook gets the name in a new field, `projectName`.
- 6a3c9b2: The same failure has the same signature in every checkout folder, on Linux, macOS and Windows. Before, the folder was a part of it, so a project that runs on two CI providers, or on a runner that changed its folder, paid for the analysis of one failure twice.
  
  A stored signature moves to the new form when its failure comes back, and keeps its count, its cluster and its analysis. Where one failure already has two stored signatures, the first one that comes back goes on, and the other one stays with its history. Workers of an older version store the old form, so update all of them together.
- ae0bff2: Notifications go to Microsoft Teams. Create a webhook with **Workflows** in the channel, then add a channel of kind **Microsoft Teams** on the Notifications page, or `kind: teams` in `flakemetry.yml`. Before, a Teams channel needed a relay of your own behind a signed webhook.
  
  - The message is a card with the event, its details and a button that opens the test or the suite. Test names and reasons are shown as they were written, so nothing in them turns into a link.
  - `kind: teams` in `flakemetry.yml` needs a server, a reporter and a CLI from this release. Older ones refuse the kind.

### Patch Changes

- ee3b0bd: A suite alert is sent for every project. When suites of the same name got worse in two projects on one day, a channel for the whole instance got the first alert and dropped the second. The `dedupeKey` of `suite_regressed` and `suite_slowed` now holds the project: `suite_regressed:<project>:<suite>:<day>`.
  
  A signed webhook gets alerts about suites with any name. Before, an alert about a suite named in Cyrillic, or with any other letter outside Latin-1, was never delivered, because the name is part of the `X-Flakemetry-Delivery` header. Such characters are now percent-encoded in that header. The body has the name as it is.
  
  Webhook addresses on hosts such as `fd.acme.com` and `fcbarcelona.com` are accepted. They were taken for private IPv6 addresses. Private addresses are still refused, now in every way to write them, when the channel is saved and again when a message is sent.
  
  On the day of the upgrade an alert about a suite can come a second time. The worker forgets what it sent when it restarts, as before, and a receiver that remembers delivery ids sees a new id.
- 487d503: A failure that got no root-cause analysis the first time gets one when it comes back. Before, only a signature that was new in a run reached the model. When the provider was down, the job ran out of time or the daily budget was spent at that moment, the signature was no longer new the next time and never got an analysis, although the alert about the budget says that analysis is paused until tomorrow. Failures that are new in a run still go first.
  
  The tokens of every answer count against the daily budget. Before, an answer that was not a readable analysis was not recorded, so a model that answered badly could use many times the budget. The usage pages show the same number as the budget. Several workers now share the budget of a project during a run, and only one of them asks about a signature.
  
  An answer that cannot be read is asked for again after one day, then after two, four and seven. After two failed requests in a row a worker leaves the provider alone for a minute, and longer while it stays down, up to an hour.
  
  In the first days after the upgrade more of the budget can be used, because failures that were left without an analysis before are analysed when they come back. The new migration adds three columns to `error_signature` and one empty table.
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
- 6cbe4c3: Tests whose parameters differ only inside a nested object are told apart. Before, the keys inside nested objects were ignored, so `{ user: { role: 'admin' } }` and `{ user: { role: 'guest' } }` shared one history, and when one of them failed, both looked flaky.
  
  Nothing changes for flat parameters, variants and lists of plain values: their tests keep their history, quarantine and score.
  
  Tests with nested parameters are put right by their next run. The case that was reported first keeps the shared history and the quarantine. Every other case starts a new history without a quarantine, so if it fails, it can break a build again. The runs that are already stored stay together, because nothing recorded which case each of them was. A test with nested parameters that had also moved or been renamed keeps its history when its next run is of a new commit. When that run repeats a commit that was already reported, the test starts a new history.
  
  Update the SDK together with the server. An older SDK still takes two such cases for attempts of one test when it sends a run over OTLP.
- 07205ae: A private key in an error is taken out before the error is stored, sent to a model or posted to a chat: PKCS #8, RSA, EC, OpenSSH and PGP keys, in plain text and in JSON, also when the text was cut off before the key ends. Public keys and certificates stay.
- 02f6453: A processed run no longer stays in the ingestion queue. Before, every report was kept there in full, with its errors and stacks, until the project was deleted. Retention pruned the executions and left this copy, and the table grew by the size of every upload.
  
  Now a job loses its report when it is done, and keeps its key and a digest so the same run sent again is still recognised. A run that failed five times keeps its report for 30 days, or for the project's execution window if that is shorter. The first sweep after the update clears what is there already, in small batches. Postgres reuses the space; `VACUUM FULL ingestion_job` gives it back to the disk.
  
  One project that cannot be swept no longer stops retention for the projects after it. The error is logged with the project's id and the sweep goes on. Executions are pruned before artifacts, so they do not wait for a bucket that is down.
- b720e38: A retry sent over OTLP points at the attempt it repeats. Before, when tests ran in parallel, it could be stored as a retry of another test, because the server read the place of the attempt in the order the tests started and the reporter counted it in the order they ended.
  
  The reporters now send the place of every test in the run as `test.index`. The server also finds the right attempt for reporters that are already installed and do not send it, so updating the server alone is enough. Links that are already stored wrong stay as they are. No score and no page reads them, only the export does.
- 38098f9: A basic login is taken out of an error also when the word `basic` stands before it twice, as in `password: basic Basic dXNlcjpwYXNz`. An error that is read back from the database and scrubbed again stays as it is, so it keeps its signature.
- 967d549: A run with a NUL character or half of a surrogate pair in it is stored. Tests of binary formats print such characters. Before, Postgres refused the whole run: `/v1/ingest` and `/v1/traces` answered `500`, also to every retry, and the run never arrived. Now each of these characters is stored as `�`, in errors, titles, parameters, attributes and everywhere else in the run.
  
  Runs that were refused before are not on the server. Report them again to have them.
- 38f9826: Two workers no longer file the same tracker issue twice. Before, every worker swept every project on its own, so two workers that started together both filed an issue for the same flaky test, and only one of the two was ever updated or closed. Now one worker at a time sweeps a project. A worker that stops after it filed an issue and before it recorded it does not leave a second one behind either: the next sweep finds the issue and goes on with it.
  
  The issue of a test that recovered closes in a large project too. Before, a sweep looked at the 200 tests with the highest scores, and a test that recovered has a low one, so its issue could stay open forever. Now every test with an open issue is looked at. A sweep closes, reopens and files issues before it updates texts, so many updates no longer keep an issue from closing.
  
  A request to GitHub or GitLab is given up after 30 seconds.
  
  Issues that were filed twice before this release stay open. Close the one that the page of the test does not link to by hand.
- 5207e32: The tracker no longer changes issues it did not file.
  
  It knew an issue by its number only. After a project got another repository, the next sweep took the issue with the same number there, put its own text into it, and closed it when the test recovered. The worker now checks that an issue is in the repository of the project, or has the hidden line that names the test. It leaves any other issue alone and files a new one for a test that is still flaky.
  
  An issue that was deleted on GitHub made every sweep fail for its test. The test gets a new issue now.
- b720e38: Runs whose commit is not known are no longer compared with one another as one commit. They are stored with the commit `0000000`, and the score took them all for the same code. A test that was green before a change and red after it looked like a flake: the same twelve runs scored 0.63 without commits and 0.23 with them. Now only the retries inside one such run count as results on one commit.
  
  Two more places made the same mistake. Bisect could say that a test failed on the same commit as its last green run, or name `0000000` as the commit that broke it. Now it leaves these runs out. And a failure that many tests shared was set aside because the test had passed in another run without a commit. Now such a failure counts.
  
  A test gets its new score the next time it runs. `@flakemetry/contracts` has the placeholder as `UNKNOWN_COMMIT`, with `isKnownCommit` to check for it.
- bd1be36: A run with a very long test title, suite or file path is stored.
  
  The server accepted such a run and then could not store it, because a database index takes at most about 2,700 bytes. All tests of the run were missing from the dashboard. A name over 1,000 bytes is now stored cut, with `…` and eight characters that tell it from others with the same start. A test is still recognized by its whole name.
- f6275c4: A large run over a long history no longer stops the worker. Before, scoring loaded the last 500 executions of every test of the run at once. A run of 5000 tests could need 3 GB, and the chart gives the worker 768 MB. Now it loads them in parts, and the same run takes about 600 MB. The scores are the same.
  
  A run that stops the worker on every attempt goes to the dead letter queue after the fifth. Before, only a run that failed with an error got there, so one that ended the process was handed out again and again and held up the queue. It now shows on the dashboard with the other failed runs, and `flakemetry.worker.jobs_dead_lettered` counts it. That counter starts at zero when the worker starts, so an alert on its increase also sees the first one.
  
  The worker takes one run from the queue at a time. Before, it took five, and each of them lost an attempt when the first one stopped the worker.
  
  Tests with the same name that an earlier version joined are separated over several runs when their history is long. One run moves at most 25,000 days of history, so the first run after an update does not have to hold all of it. Until a test's turn comes it stays joined, as before.
- Updated dependencies [2ce9b07]
- Updated dependencies [a092c95]
- Updated dependencies [6136295]
- Updated dependencies [98a45e3]
- Updated dependencies [967d549]
- Updated dependencies [6cbe4c3]
- Updated dependencies [6a3c9b2]
- Updated dependencies [07205ae]
- Updated dependencies [3dc2d2b]
- Updated dependencies [b720e38]
- Updated dependencies [38098f9]
- Updated dependencies [ae0bff2]
- Updated dependencies [5207e32]
- Updated dependencies [b720e38]
- Updated dependencies [bd1be36]
  - @flakemetry/contracts@1.3.0
  - @flakemetry/core@1.3.0
  - @flakemetry/notify@0.1.1
  - @flakemetry/queries@0.0.15
  - @flakemetry/ai@0.0.15
  - @flakemetry/db@0.0.4
  - @flakemetry/plugin-host@0.0.11
  - @flakemetry/storage@0.0.14

## 0.1.7

### Patch Changes

- 04f0197: Merging two tests keeps the quarantine and the plugin signals of the merged one. Before, both were deleted with it, so a test that a person had put in quarantine was out of it after a merge, and its next failure broke the build again.
  
  Now the decision of a person about the merged test holds for the remaining one. When somebody decided about both, the decision about the remaining test stays, and the audit log names the one that was dropped. Plugin signals move to the remaining test unless it already has the same one. Undoing the merge gives each test back what it had.
  
  A quarantine that an earlier merge dropped cannot be found again. Set it once more on the page of the remaining test.
- 04f0197: Merges of merged tests can be undone one by one. Before, after A was merged into B and B into C, undoing the second merge gave B a new id. The first merge could then not be undone, and A stayed inside B. Now an undo gives a test its old id back, so old links to it work again too.
  
  The new migration reconnects the merges that were cut off this way. It changes only those rows. Runs that arrived before version `v2026.12.17.2` may stay with B, because nothing says any more that they were of A.
  
  A test that is split off from another one keeps its parameters. Before, it lost them, and its page showed none.
- 013d792: A run on a day whose raw executions are partly pruned adds to the daily statistics of its tests and suites. Before, the worker counted the day again from the executions that were left, so the numbers got smaller. This happened to a run that arrived late, and after every cleanup when `FLAKEMETRY_STORAGE_MAX_EXECUTIONS` was lower than what a project reports in a day.
  
  A run that is reported again is still counted once, also when its executions are already pruned. When the second report leaves out a test, that test no longer counts the run. Runs of one project that are processed at the same time no longer overwrite each other's daily numbers.
  
  The new migration adds one empty column to `daily_test_stats` and `suite_daily`. Days that already lost counts cannot be repaired, because the executions behind them are gone.

## 0.1.6

### Patch Changes

- 319ecd1: Merging two tests, splitting one or undoing a merge keeps the daily history. Before, the history was built again from the runs that are still stored, so every day older than the execution retention window was deleted, for both tests. With the default of 90 days, a merge could remove most of a year of trends.
  
  A merge now adds the days of the two tests together. Undoing it gives both tests the days they had before, and the runs that arrived since go to the test they belong to. A split, and the separation of two tests with the same name that the worker does by itself, divides the days whose runs are still stored and leaves the older ones with the original test. The `restitch` command keeps the history in the same way.
  
  History that is already lost cannot be brought back. A merge made before this version can still be undone: the days it has now stay with the remaining test, and the restored test gets what its stored runs show.
  
  This needs the new migration, which adds two empty columns, allows a third to be empty, and does not rewrite a table. A merge now stores the days that its undo needs, about 6 KB for a year of one test and 12 KB when both tests have a year, until the merge is undone.
- 319ecd1: Merging two tests keeps their tracker issue. Before, the issue of the merged test was forgotten: it stayed open on GitHub or GitLab, and nothing updated or closed it any more. Now the remaining test takes it over. When both tests have an issue, the one of the remaining test goes on, and the next sync closes the other with a comment that links to it. When only the other issue is open, the open one goes on. Undoing the merge gives each test its own issue back.
  
  Issues that were forgotten by an earlier merge are not found again. Close them by hand.

## 0.1.5

### Patch Changes

- 403ede2: Tests with the same suite, title and parameters in different files are separate tests. Before, they were stored as one, so a `renders` that always fails in one file and a `renders` that always passes in another read as one flaky test. A new path is now taken for a move only when the known test is no longer in its old file, in the same run or in any other run of that commit. A file or a folder that really moved keeps its history.
  
  When shards or a run of only some files make a new file look like a move, the first run that shows both files puts it right. The new file gets its own test, with the runs that came through it. Two tests you merged yourself stay merged.
  
  Tests that were already joined separate by themselves: from their next run on each file has its own history. The old runs stay with one of them, and cannot be divided by hand either, because nothing recorded which file they came from. The score of that test recovers as new runs arrive, slowly at first. With twenty mixed runs of two files behind it, a score of 0.80 is 0.70 after 20 clean runs and 0.57 after 100. The old runs stop counting after 500 newer ones, or earlier if you prune executions.
  
  Splitting a test on its page now takes the runs that really came through that stitch, and undoing a merge also gives back the runs that arrived after it. This needs the new migration, which adds one empty column and does not rewrite the table.
- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [403ede2]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/core@1.2.0
  - @flakemetry/ai@0.0.14
  - @flakemetry/db@0.0.3
  - @flakemetry/plugin-host@0.0.10
  - @flakemetry/queries@0.0.14
  - @flakemetry/storage@0.0.13

## 0.1.4

### Patch Changes

- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/contracts@1.1.0
  - @flakemetry/ai@0.0.13
  - @flakemetry/core@1.1.1
  - @flakemetry/db@0.0.2
  - @flakemetry/plugin-host@0.0.9
  - @flakemetry/queries@0.0.13
  - @flakemetry/storage@0.0.12

## 0.1.3

### Patch Changes

- Updated dependencies [5f3d3f8]
- Updated dependencies [6840e11]
  - @flakemetry/core@1.1.0
  - @flakemetry/ai@0.0.12
  - @flakemetry/db@0.0.1
  - @flakemetry/queries@0.0.12

## 0.1.2

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/core@1.0.0
  - @flakemetry/ai@0.0.11
  - @flakemetry/plugin-host@0.0.8
  - @flakemetry/queries@0.0.11
  - @flakemetry/storage@0.0.11

## 0.1.1

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/ai@0.0.10
  - @flakemetry/core@0.4.2
  - @flakemetry/plugin-host@0.0.7
  - @flakemetry/queries@0.0.10
  - @flakemetry/storage@0.0.10

## 0.1.0

### Minor Changes

- 47937b0: A run that an OpenTelemetry SDK exports in several requests is stored whole. `POST /v1/traces` used to treat each request as a run: one without the `test.run` span was refused with `400`, and the one carrying it was stored with only its own cases. The API now holds spans by project and trace id, answers each export with `200`, and drops a span id it already holds, so a retried export adds nothing. The worker assembles a trace into one batch once its `test.run` span has arrived and either it has the spans the run span declares in `flakemetry.trace.span_count` or 15 seconds have passed, and processes it as it would a single export. A span that arrives after that is refused in the OTLP partial success with the reason, and a trace whose run span never arrives is expired 6 hours after its last span. The runs page lists both, beside the batches that failed every retry. `FLAKEMETRY_OTLP_GRACE_MS` and `FLAKEMETRY_OTLP_EXPIRY_MS` set the two times on the worker, and `FLAKEMETRY_MAX_STAGED_SPANS` bounds the spans the API holds, answering `503` with `Retry-After` past it.

### Patch Changes

- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0
  - @flakemetry/ai@0.0.9
  - @flakemetry/core@0.4.1
  - @flakemetry/plugin-host@0.0.6
  - @flakemetry/queries@0.0.9
  - @flakemetry/storage@0.0.9

## 0.0.9

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/core@0.4.0
  - @flakemetry/ai@0.0.8
  - @flakemetry/plugin-host@0.0.5
  - @flakemetry/queries@0.0.8
  - @flakemetry/storage@0.0.8

## 0.0.8

### Patch Changes

- 4404d51: A tracker issue for a flaky test now carries the root-cause analysis the test page shows for its latest failure, so a repeat failure gets the analysis written for the first failure with the same error. The issue says which failure that was and when, and whether the analysis came from a language model or was taken from a known issue. An open issue that shows no analysis is also updated once one exists, not only when the score moves, so issues filed before this change get theirs on the next sweep.

## 0.0.7

### Patch Changes

- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/ai@0.0.7
  - @flakemetry/core@0.3.1
  - @flakemetry/plugin-host@0.0.4
  - @flakemetry/queries@0.0.7
  - @flakemetry/storage@0.0.7

## 0.0.6

### Patch Changes

- Updated dependencies [cd650e8]
- Updated dependencies [a39cda2]
- Updated dependencies [52c2efa]
- Updated dependencies [6d1a75e]
- Updated dependencies [be44ef1]
- Updated dependencies [29227ef]
- Updated dependencies [ecf9da1]
- Updated dependencies [2621169]
- Updated dependencies [e537939]
- Updated dependencies [5644555]
- Updated dependencies [3b96511]
- Updated dependencies [d067b41]
- Updated dependencies [a8c2e78]
- Updated dependencies [8266a7b]
  - @flakemetry/contracts@0.5.0
  - @flakemetry/core@0.3.0
  - @flakemetry/ai@0.0.6
  - @flakemetry/plugin-host@0.0.3
  - @flakemetry/queries@0.0.6
  - @flakemetry/storage@0.0.6

## 0.0.5

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/core@0.2.0
  - @flakemetry/ai@0.0.5
  - @flakemetry/plugin-host@0.0.2
  - @flakemetry/queries@0.0.5
  - @flakemetry/storage@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [63cd348]
- Updated dependencies [6f71e52]
- Updated dependencies [49cb6b1]
- Updated dependencies [2d07cc2]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/notify@0.1.0
  - @flakemetry/core@0.1.3
  - @flakemetry/ai@0.0.4
  - @flakemetry/plugin-host@0.0.1
  - @flakemetry/queries@0.0.4
  - @flakemetry/storage@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/ai@0.0.3
  - @flakemetry/core@0.1.2
  - @flakemetry/queries@0.0.3
  - @flakemetry/storage@0.0.3

## 0.0.2

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/ai@0.0.2
  - @flakemetry/core@0.1.1
  - @flakemetry/queries@0.0.2
  - @flakemetry/storage@0.0.2

## 0.0.1

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
  - @flakemetry/core@0.1.0
  - @flakemetry/ai@0.0.1
