# @flakemetry/notify

## 0.2.1

### Patch Changes

- 2cc90a2: The worker reads at most the first 200 characters of what a webhook, a chat or a tracker answers to a refused message, and nothing of any other answer to a webhook. Before, it read the whole answer first, so a very large one could take the memory of the worker.

## 0.2.0

### Minor Changes

- 12a8432: The page Notifications shows whether a channel works. Before, a channel with a wrong address or without mail settings looked like one that works, and only the log of the worker knew.
  
  - **Send test.** An owner or an admin can send a test message to any channel and sees within seconds whether it arrived. The worker sends it, so it takes the same way as a real message. The limit is one test in ten seconds for a channel, and each one is in the audit log.
  - **State.** For each channel the page shows when a message was last delivered, and that the last one failed. Owners and admins also see why, for example `the server answered 404` or `no SMTP settings on the worker`. No address and no secret is in it.
  - **Signed webhooks.** A test is a signed delivery with the event `channel_test`. A receiver that acts on every event it gets should skip this one.
  
  Update the worker together with the dashboard. An older worker does not know about tests, and the page then says that no worker took the test.

### Patch Changes

- a2191fd: A slow notification channel no longer holds up the others. The worker sent a message to one channel after another, so a mail server that took the connection and then went silent kept the Slack or Teams message of the same event back for up to ten minutes. Now every channel gets the message at the same time, and the worker gives a mail server a minute at most between two answers. A line about a failed message in the log of the worker starts with `notify:` once, not twice.
- 8c9d4ee: The address of a webhook cannot hold a name and a password (`https://user:password@host`) any more. No message ever arrived at such an address, because a request cannot be sent to it, and each attempt wrote the whole address into the log of the worker. The dashboard refuses it now, and the page Notifications says what is wrong with one that is already stored.

## 0.1.1

### Patch Changes

- 5207e32: The tracker no longer changes issues it did not file.
  
  It knew an issue by its number only. After a project got another repository, the next sweep took the issue with the same number there, put its own text into it, and closed it when the test recovered. The worker now checks that an issue is in the repository of the project, or has the hidden line that names the test. It leaves any other issue alone and files a new one for a test that is still flaky.
  
  An issue that was deleted on GitHub made every sweep fail for its test. The test gets a new issue now.

## 0.1.0

### Minor Changes

- 6f71e52: New `ai_budget_spent` notification, sent when a project's daily LLM token budget runs out and root-cause analysis pauses. Subscribe on any channel — Slack, Discord, email or a signed webhook. Deduplicated per project per day, since the budget is re-checked on every run.
