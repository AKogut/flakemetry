---
'@flakemetry/web': minor
'@flakemetry/worker': minor
'@flakemetry/notify': minor
'@flakemetry/queries': minor
'@flakemetry/db': patch
---

The page Notifications shows whether a channel works. Before, a channel with a wrong address or without mail settings looked like one that works, and only the log of the worker knew.

- **Send test.** An owner or an admin can send a test message to any channel and sees within seconds whether it arrived. The worker sends it, so it takes the same way as a real message. The limit is one test in ten seconds for a channel, and each one is in the audit log.
- **State.** For each channel the page shows when a message was last delivered, and that the last one failed. Owners and admins also see why, for example `the server answered 404` or `no SMTP settings on the worker`. No address and no secret is in it.
- **Signed webhooks.** A test is a signed delivery with the event `channel_test`. A receiver that acts on every event it gets should skip this one.

Update the worker together with the dashboard. An older worker does not know about tests, and the page then says that no worker took the test.
