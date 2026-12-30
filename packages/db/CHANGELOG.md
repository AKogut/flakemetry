# @flakemetry/db

## 0.0.11

### Patch Changes

- Updated dependencies [d108850]
- Updated dependencies [d108850]
- Updated dependencies [d7b23f0]
  - @flakemetry/core@1.6.0
  - @flakemetry/contracts@1.6.2

## 0.0.10

### Patch Changes

- Updated dependencies [76c2eb1]
- Updated dependencies [cc29e29]
- Updated dependencies [fe71b95]
- Updated dependencies [ec6cdc7]
  - @flakemetry/core@1.5.1
  - @flakemetry/contracts@1.6.1

## 0.0.9

### Patch Changes

- Updated dependencies [575117f]
  - @flakemetry/core@1.5.0

## 0.0.8

### Patch Changes

- 118eef4: Migrations check the certificate of the database when `DATABASE_URL` has `sslmode=verify-full` or `sslmode=verify-ca`. Before, only the api, the worker and the dashboard did, and the migration accepted any certificate. The Helm chart gives `database.caBundle` to the migration job too.
  
  A database whose certificate the app refuses is now refused by the migration as well, so an upgrade stops there. If that happens, set `database.caBundle`, or `NODE_EXTRA_CA_CERTS` outside Kubernetes, to the CA of the database.

## 0.0.7

### Patch Changes

- Updated dependencies [39662fa]
- Updated dependencies [1bd8b5b]
  - @flakemetry/contracts@1.6.0
  - @flakemetry/core@1.4.0

## 0.0.6

### Patch Changes

- Updated dependencies [e4a724e]
- Updated dependencies [aa966e3]
- Updated dependencies [20364c9]
  - @flakemetry/core@1.3.2
  - @flakemetry/contracts@1.5.0

## 0.0.5

### Patch Changes

- 12a8432: The page Notifications shows whether a channel works. Before, a channel with a wrong address or without mail settings looked like one that works, and only the log of the worker knew.
  
  - **Send test.** An owner or an admin can send a test message to any channel and sees within seconds whether it arrived. The worker sends it, so it takes the same way as a real message. The limit is one test in ten seconds for a channel, and each one is in the audit log.
  - **State.** For each channel the page shows when a message was last delivered, and that the last one failed. Owners and admins also see why, for example `the server answered 404` or `no SMTP settings on the worker`. No address and no secret is in it.
  - **Signed webhooks.** A test is a signed delivery with the event `channel_test`. A receiver that acts on every event it gets should skip this one.
  
  Update the worker together with the dashboard. An older worker does not know about tests, and the page then says that no worker took the test.
- Updated dependencies [9d105cf]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [3032555]
- Updated dependencies [59c4c3c]
- Updated dependencies [f142d8a]
  - @flakemetry/contracts@1.4.0
  - @flakemetry/core@1.3.1

## 0.0.4

### Patch Changes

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

## 0.0.3

### Patch Changes

- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [403ede2]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/core@1.2.0

## 0.0.2

### Patch Changes

- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/contracts@1.1.0
  - @flakemetry/core@1.1.1

## 0.0.1

### Patch Changes

- Updated dependencies [5f3d3f8]
- Updated dependencies [6840e11]
  - @flakemetry/core@1.1.0
