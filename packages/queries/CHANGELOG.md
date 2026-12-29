# @flakemetry/queries

## 0.1.6

### Patch Changes

- Updated dependencies [d108850]
- Updated dependencies [d108850]
- Updated dependencies [d7b23f0]
  - @flakemetry/core@1.6.0
  - @flakemetry/contracts@1.6.2
  - @flakemetry/ai@0.0.21
  - @flakemetry/db@0.0.11

## 0.1.5

### Patch Changes

- Updated dependencies [76c2eb1]
- Updated dependencies [cc29e29]
- Updated dependencies [fe71b95]
- Updated dependencies [ec6cdc7]
  - @flakemetry/core@1.5.1
  - @flakemetry/contracts@1.6.1
  - @flakemetry/ai@0.0.20
  - @flakemetry/db@0.0.10

## 0.1.4

### Patch Changes

- Updated dependencies [575117f]
  - @flakemetry/core@1.5.0
  - @flakemetry/ai@0.0.19
  - @flakemetry/db@0.0.9

## 0.1.3

### Patch Changes

- b88b288: Artifact storage no longer trusts a silent or partial answer. A request to a store that never answers ends after a minute instead of holding the retention and erasure sweeps forever, an object the store refused to delete is reported and not counted as deleted, and upload links no longer carry the checksum of an empty body. An artifact uploaded through a link issued just before an erasure is removed as well.
- bb64110: Merging two tests, splitting one or undoing a merge works while a worker stores a long run with the same tests. Such a change gave up after 5 seconds and showed an error page. Now it waits for the worker. A move of the test that the worker recorded in the meantime is kept. It was lost before, so the next run could make a new test of it.
  
  Two workers that meet the same new error at the same moment both finish. One of the two jobs failed and was tried again, and an empty error cluster was left behind.
  
  A test with a very long name or suite gets its tracker issue. The title was longer than GitHub and GitLab accept, so the issue was refused every hour, and 20 such tests kept all others of the project from getting theirs. The title is now cut to 255 characters and keeps the parameters.
- Updated dependencies [118eef4]
  - @flakemetry/db@0.0.8

## 0.1.2

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0
  - @flakemetry/core@1.4.0
  - @flakemetry/ai@0.0.18
  - @flakemetry/db@0.0.7

## 0.1.1

### Patch Changes

- Updated dependencies [e4a724e]
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/core@1.3.2
  - @flakemetry/contracts@1.5.0
  - @flakemetry/ai@0.0.17
  - @flakemetry/db@0.0.6

## 0.1.0

### Minor Changes

- 12a8432: The page Notifications shows whether a channel works. Before, a channel with a wrong address or without mail settings looked like one that works, and only the log of the worker knew.
  
  - **Send test.** An owner or an admin can send a test message to any channel and sees within seconds whether it arrived. The worker sends it, so it takes the same way as a real message. The limit is one test in ten seconds for a channel, and each one is in the audit log.
  - **State.** For each channel the page shows when a message was last delivered, and that the last one failed. Owners and admins also see why, for example `the server answered 404` or `no SMTP settings on the worker`. No address and no secret is in it.
  - **Signed webhooks.** A test is a signed delivery with the event `channel_test`. A receiver that acts on every event it gets should skip this one.
  
  Update the worker together with the dashboard. An older worker does not know about tests, and the page then says that no worker took the test.

### Patch Changes

- 9564ecc: The audit log names who did it, also after they left the workspace, and whom or what an entry is about: the person, token, invitation, team or test instead of an id nobody can look up. A deleted notification channel leaves its kind. Entries older than the first page are now a click away; the page used to end after 200.
- 2120a2d: The pull request comment and the comment of the gate always fit in the 65,536 characters GitHub allows. Before, GitHub refused the comment when some 400 tests failed at once. A comment that is too long now leaves tests out and says how many, and the gate lists new failures first.
  
  The gate says what it found when it does not block. With `strictness: off` it said "Passed" and "no new failures" also when there were some. Now it says "Report only" with the numbers. With `strictness: any` the comment also counts the known flakes it blocks on.
- 3032555: A run with a very long branch or CI run id is stored. Before, the API answered `202`, the database could not index the text, and the run was lost after five attempts. Now a branch or a CI run id of more than 1,000 bytes is stored cut, with `…` and eight characters that tell it from others with the same start, as the name of a test is. The shards of the run stay together, and the filter by branch, the summary of a commit and the gate find it by the whole text.
  
  An error with one word of several thousand letters, or with several megabytes of hexadecimal digits, is grouped with similar errors like any other. Before, its run had no error groups, analysis and alerts.
- 6edec2d: A project or a workspace is erased by one worker at a time, however long it takes. An erasure that ran for more than fifteen minutes, or waited that long behind others, was started a second time next to the first, by another worker or by the same one. Then the two got in each other's way, and the record could show the wrong number of deleted rows or a failure. Now a worker takes one request at a time and shows every minute that it is still at work.
- Updated dependencies [9d105cf]
- Updated dependencies [12a8432]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [59c4c3c]
- Updated dependencies [f142d8a]
  - @flakemetry/contracts@1.4.0
  - @flakemetry/db@0.0.5
  - @flakemetry/core@1.3.1
  - @flakemetry/ai@0.0.16

## 0.0.15

### Patch Changes

- 5207e32: The tracker no longer changes issues it did not file.
  
  It knew an issue by its number only. After a project got another repository, the next sweep took the issue with the same number there, put its own text into it, and closed it when the test recovered. The worker now checks that an issue is in the repository of the project, or has the hidden line that names the test. It leaves any other issue alone and files a new one for a test that is still flaky.
  
  An issue that was deleted on GitHub made every sweep fail for its test. The test gets a new issue now.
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
- Updated dependencies [b720e38]
- Updated dependencies [bd1be36]
  - @flakemetry/contracts@1.3.0
  - @flakemetry/core@1.3.0
  - @flakemetry/ai@0.0.15
  - @flakemetry/db@0.0.4

## 0.0.14

### Patch Changes

- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [403ede2]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/core@1.2.0
  - @flakemetry/ai@0.0.14
  - @flakemetry/db@0.0.3

## 0.0.13

### Patch Changes

- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/contracts@1.1.0
  - @flakemetry/ai@0.0.13
  - @flakemetry/core@1.1.1
  - @flakemetry/db@0.0.2

## 0.0.12

### Patch Changes

- Updated dependencies [5f3d3f8]
- Updated dependencies [6840e11]
  - @flakemetry/core@1.1.0
  - @flakemetry/ai@0.0.12
  - @flakemetry/db@0.0.1

## 0.0.11

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/core@1.0.0
  - @flakemetry/ai@0.0.11

## 0.0.10

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/ai@0.0.10
  - @flakemetry/core@0.4.2

## 0.0.9

### Patch Changes

- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0
  - @flakemetry/ai@0.0.9
  - @flakemetry/core@0.4.1

## 0.0.8

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/core@0.4.0
  - @flakemetry/ai@0.0.8

## 0.0.7

### Patch Changes

- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/ai@0.0.7
  - @flakemetry/core@0.3.1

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

## 0.0.5

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/core@0.2.0
  - @flakemetry/ai@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [63cd348]
- Updated dependencies [49cb6b1]
- Updated dependencies [2d07cc2]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/core@0.1.3
  - @flakemetry/ai@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/ai@0.0.3
  - @flakemetry/core@0.1.2

## 0.0.2

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/ai@0.0.2
  - @flakemetry/core@0.1.1

## 0.0.1

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
