# @flakemetry/worker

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
