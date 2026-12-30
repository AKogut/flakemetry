# @flakemetry/web

## 0.2.6

### Patch Changes

- Updated dependencies [d108850]
- Updated dependencies [d108850]
- Updated dependencies [d7b23f0]
  - @flakemetry/core@1.6.0
  - @flakemetry/contracts@1.6.2
  - @flakemetry/db@0.0.11
  - @flakemetry/queries@0.1.6
  - @flakemetry/storage@0.0.20

## 0.2.5

### Patch Changes

- Updated dependencies [76c2eb1]
- Updated dependencies [cc29e29]
- Updated dependencies [fe71b95]
- Updated dependencies [ec6cdc7]
  - @flakemetry/core@1.5.1
  - @flakemetry/contracts@1.6.1
  - @flakemetry/db@0.0.10
  - @flakemetry/queries@0.1.5
  - @flakemetry/storage@0.0.19

## 0.2.4

### Patch Changes

- Updated dependencies [575117f]
  - @flakemetry/core@1.5.0
  - @flakemetry/db@0.0.9
  - @flakemetry/queries@0.1.4

## 0.2.3

### Patch Changes

- 4481504: The dashboard no longer names its framework in the `X-Powered-By` header.
- 83cbddb: The Teams page no longer names restricted projects to people who cannot open them. The "Access" line of a team listed every project the team is granted, so any member or viewer of the workspace could read the names. Now it lists only the projects you can open yourself. Owners and admins still see them all.
- Updated dependencies [b88b288]
- Updated dependencies [bb64110]
- Updated dependencies [2cc90a2]
- Updated dependencies [118eef4]
  - @flakemetry/storage@0.0.18
  - @flakemetry/queries@0.1.3
  - @flakemetry/notify@0.2.1
  - @flakemetry/db@0.0.8

## 0.2.2

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0
  - @flakemetry/core@1.4.0
  - @flakemetry/db@0.0.7
  - @flakemetry/queries@0.1.2
  - @flakemetry/storage@0.0.17

## 0.2.1

### Patch Changes

- Updated dependencies [e4a724e]
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/core@1.3.2
  - @flakemetry/contracts@1.5.0
  - @flakemetry/db@0.0.6
  - @flakemetry/queries@0.1.1
  - @flakemetry/storage@0.0.16

## 0.2.0

### Minor Changes

- 12a8432: The page Notifications shows whether a channel works. Before, a channel with a wrong address or without mail settings looked like one that works, and only the log of the worker knew.
  
  - **Send test.** An owner or an admin can send a test message to any channel and sees within seconds whether it arrived. The worker sends it, so it takes the same way as a real message. The limit is one test in ten seconds for a channel, and each one is in the audit log.
  - **State.** For each channel the page shows when a message was last delivered, and that the last one failed. Owners and admins also see why, for example `the server answered 404` or `no SMTP settings on the worker`. No address and no secret is in it.
  - **Signed webhooks.** A test is a signed delivery with the event `channel_test`. A receiver that acts on every event it gets should skip this one.
  
  Update the worker together with the dashboard. An older worker does not know about tests, and the page then says that no worker took the test.

### Patch Changes

- 9564ecc: The audit log names who did it, also after they left the workspace, and whom or what an entry is about: the person, token, invitation, team or test instead of an id nobody can look up. A deleted notification channel leaves its kind. Entries older than the first page are now a click away; the page used to end after 200.
- ba5997e: The menu of the dashboard marks the open page, also for screen readers. Tests that differ only in their parameters show them on every list. Long names stay inside the page. A date in another year names the year. The runs list calls its numbers attempts, which they are, and names each one. When a run could not be processed or a deletion failed, only owners and admins see the technical reason, so a visitor of a public project no longer reads the text of a database error.
- 8c9d4ee: The address of a webhook cannot hold a name and a password (`https://user:password@host`) any more. No message ever arrived at such an address, because a request cannot be sent to it, and each attempt wrote the whole address into the log of the worker. The dashboard refuses it now, and the page Notifications says what is wrong with one that is already stored.
- 59c4c3c: An address or a request with a value nobody can use gets a normal answer instead of an error of the server. The Runs page shows the newest runs when its address holds a broken `cursor` or `branch`, and the sign-in page opens when `next` is in the address twice. The API answers `400` to text with a NUL character in the reason of a quarantine and in the channels of `flakemetry.yml`, and says in words which parameter is wrong.
  
  When the API does fail, for example because it cannot reach its database, the answer is `internal_error` with the id of the request, and the reason is in the log under that id. Before, the answer held the text of the database driver.
- f142d8a: The Policy page shows for every setting which value applies and where it comes from. Eight settings did not say it: when a `FLAKEMETRY_*` variable on the server overrode the CI cost, the developer cost, the minutes lost or the tracker settings, the page kept showing the saved value and never said that it had no effect. It now names the variable. The page also says that retention works the other way round: there the variable is only the default. The Data page shows how long artifacts are really kept, which is never shorter than the executions they belong to.
- 8c9d4ee: On the page of a test, the buttons that split a test, merge one into it or undo a merge look like the secondary actions they are. They had no style of their own and were as loud as the main button of the page.
- 991183b: The menu of a project has a Settings group, which is where the guides and the command line send people. The Usage page links back to the projects.
- b99b47d: The Ingest tokens page can make a token with the quarantine scope. `flakemetry quarantine` and `POST /v1/tests/:id/quarantine` ask for one, but the page only offered ingest and read, so nobody could use them. The form says what each scope is for, the list shows the scopes of every token, and a token with nothing ticked is refused instead of quietly getting ingest.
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
  - @flakemetry/storage@0.0.15

## 0.1.0

### Minor Changes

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
- ab85c31: The Notifications page shows the signing secret and the address of a channel to owners and admins, who can change it. Members and viewers see the kind, the events and the host. To give a signed webhook a new secret, remove the channel and add it again.
- 3dc2d2b: A failed export no longer stops the API. Before, when the database or the artifact store failed while `GET /v1/export` was being sent, the API process exited and every other request went with it. In the dashboard the same failure left a download that never ended.
  
  Now the connection is closed, so the download fails at once and the archive has no `summary` line. The history on the **Data** page shows the export as `failed` with the reason. An export that the client closed before its end is shown as `failed` too, and the server stops reading the project for it.
  
  Exports that an earlier version lost stay `running` in the history. Nothing says any more how they ended.
- 85575c7: The project export leaves out the address of a notification channel, which is a webhook URL or an email address. The other fields of the channel stay in the archive.
  
  The audit log is in the archive that an owner or an admin downloads from the dashboard. A member or a viewer gets the archive without it, and so does `GET /v1/export`, because a token has no role. This is the rule that the audit log page has.
  
  The first line of an archive names the datasets it has. Archives downloaded with an earlier version still have both.
- a432e93: A form in the dashboard says what is wrong and keeps what you typed. Before, a webhook address without https, a wrong confirmation, a team name that is taken or a policy value out of range replaced the page with "This page couldn't load", without a reason.
  
  - Errors that nobody can fix in a form show a page of the dashboard with a reference for the log, a button to try again and a link back to the projects.
  - The sign-in page says why a sign-in was refused. Before, a person whose email was already used with GitHub came back from single sign-on to a sign-in page without a word.
  - Viewers and members no longer see the forms to create and revoke ingest tokens, and viewers no longer see the feedback form of an analysis. The server refused both already. The Members page no longer offers to remove or demote the last owner, or lets an admin try to remove an owner.
  - A role or an access level that was just saved is the one the page shows. Before, the list jumped back to the old one until the next reload.
  - A policy value that is not a number is refused. Before, it cleared the stored value.
- 84fc65b: Screenshots and badge previews load in the dashboard. Before, the browser refused every image from an address without https, so on the stack from the quickstart a trace showed broken screenshots. Now the dashboard allows the addresses of the store and the API it is configured with. It reads `FLAKEMETRY_S3_PUBLIC_ENDPOINT`, or `FLAKEMETRY_S3_ENDPOINT` when that is not set, and `FLAKEMETRY_PUBLIC_API_URL` when it starts.
  
  Badge previews did not load with https either, because the API told browsers to show a badge only on its own address. A badge can now be shown on any site.
  
  The badge snippet links to `FLAKEMETRY_DASHBOARD_URL`, and to `AUTH_URL` when that is not set. Before, it linked to the API unless the API was on port 4000. Snippets already in a README keep the old link, so copy them again. Invitation links use the same address. Before, an invitation from a dashboard on plain http, such as `http://192.168.1.5:3000`, started with https and did not open.
  
  In a compose file of your own, pass `FLAKEMETRY_DASHBOARD_URL` to the `web` service too.
- e9d41e0: The Members and Teams pages open while somebody is being removed from the workspace. Before, a page that was read at that moment could say that something went wrong.
- bc009b8: An address with an id that is not one, such as a link cut short in a chat, opens your projects or says that the page was not found. Before, it said that something went wrong.
- 84fc65b: The Cost page shows a rate with all its decimals. Before, the default of $0.008 per CI minute was shown as $0.01, and the explanation did not add up with the totals above it. All totals now have two decimals.
- b720e38: Runs whose commit is not known are no longer compared with one another as one commit. They are stored with the commit `0000000`, and the score took them all for the same code. A test that was green before a change and red after it looked like a flake: the same twelve runs scored 0.63 without commits and 0.23 with them. Now only the retries inside one such run count as results on one commit.
  
  Two more places made the same mistake. Bisect could say that a test failed on the same commit as its last green run, or name `0000000` as the commit that broke it. Now it leaves these runs out. And a failure that many tests shared was set aside because the test had passed in another run without a commit. Now such a failure counts.
  
  A test gets its new score the next time it runs. `@flakemetry/contracts` has the placeholder as `UNKNOWN_COMMIT`, with `isKnownCommit` to check for it.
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
  - @flakemetry/db@0.0.4
  - @flakemetry/storage@0.0.14

## 0.0.16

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

## 0.0.15

### Patch Changes

- 319ecd1: Merging two tests, splitting one or undoing a merge keeps the daily history. Before, the history was built again from the runs that are still stored, so every day older than the execution retention window was deleted, for both tests. With the default of 90 days, a merge could remove most of a year of trends.
  
  A merge now adds the days of the two tests together. Undoing it gives both tests the days they had before, and the runs that arrived since go to the test they belong to. A split, and the separation of two tests with the same name that the worker does by itself, divides the days whose runs are still stored and leaves the older ones with the original test. The `restitch` command keeps the history in the same way.
  
  History that is already lost cannot be brought back. A merge made before this version can still be undone: the days it has now stay with the remaining test, and the restored test gets what its stored runs show.
  
  This needs the new migration, which adds two empty columns, allows a third to be empty, and does not rewrite a table. A merge now stores the days that its undo needs, about 6 KB for a year of one test and 12 KB when both tests have a year, until the merge is undone.
- 319ecd1: Merging two tests keeps their tracker issue. Before, the issue of the merged test was forgotten: it stayed open on GitHub or GitLab, and nothing updated or closed it any more. Now the remaining test takes it over. When both tests have an issue, the one of the remaining test goes on, and the next sync closes the other with a comment that links to it. When only the other issue is open, the open one goes on. Undoing the merge gives each test its own issue back.
  
  Issues that were forgotten by an earlier merge are not found again. Close them by hand.

## 0.0.14

### Patch Changes

- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [403ede2]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/core@1.2.0
  - @flakemetry/db@0.0.3
  - @flakemetry/queries@0.0.14
  - @flakemetry/storage@0.0.13

## 0.0.13

### Patch Changes

- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/contracts@1.1.0
  - @flakemetry/core@1.1.1
  - @flakemetry/db@0.0.2
  - @flakemetry/queries@0.0.13
  - @flakemetry/storage@0.0.12

## 0.0.12

### Patch Changes

- Updated dependencies [5f3d3f8]
- Updated dependencies [6840e11]
  - @flakemetry/core@1.1.0
  - @flakemetry/db@0.0.1
  - @flakemetry/queries@0.0.12

## 0.0.11

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/core@1.0.0
  - @flakemetry/queries@0.0.11
  - @flakemetry/storage@0.0.11

## 0.0.10

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/core@0.4.2
  - @flakemetry/queries@0.0.10
  - @flakemetry/storage@0.0.10

## 0.0.9

### Patch Changes

- 47937b0: A run that an OpenTelemetry SDK exports in several requests is stored whole. `POST /v1/traces` used to treat each request as a run: one without the `test.run` span was refused with `400`, and the one carrying it was stored with only its own cases. The API now holds spans by project and trace id, answers each export with `200`, and drops a span id it already holds, so a retried export adds nothing. The worker assembles a trace into one batch once its `test.run` span has arrived and either it has the spans the run span declares in `flakemetry.trace.span_count` or 15 seconds have passed, and processes it as it would a single export. A span that arrives after that is refused in the OTLP partial success with the reason, and a trace whose run span never arrives is expired 6 hours after its last span. The runs page lists both, beside the batches that failed every retry. `FLAKEMETRY_OTLP_GRACE_MS` and `FLAKEMETRY_OTLP_EXPIRY_MS` set the two times on the worker, and `FLAKEMETRY_MAX_STAGED_SPANS` bounds the spans the API holds, answering `503` with `Retry-After` past it.
- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0
  - @flakemetry/core@0.4.1
  - @flakemetry/queries@0.0.9
  - @flakemetry/storage@0.0.9

## 0.0.8

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/core@0.4.0
  - @flakemetry/queries@0.0.8
  - @flakemetry/storage@0.0.8

## 0.0.7

### Patch Changes

- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/core@0.3.1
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
  - @flakemetry/queries@0.0.6
  - @flakemetry/storage@0.0.6

## 0.0.5

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/core@0.2.0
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
  - @flakemetry/queries@0.0.4
  - @flakemetry/storage@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/core@0.1.2
  - @flakemetry/queries@0.0.3
  - @flakemetry/storage@0.0.3

## 0.0.2

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/core@0.1.1
  - @flakemetry/queries@0.0.2
  - @flakemetry/storage@0.0.2

## 0.0.1

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
  - @flakemetry/queries@0.0.1
