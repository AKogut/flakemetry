---
'@flakemetry/notify': patch
'@flakemetry/worker': patch
---

A slow notification channel no longer holds up the others. The worker sent a message to one channel after another, so a mail server that took the connection and then went silent kept the Slack or Teams message of the same event back for up to ten minutes. Now every channel gets the message at the same time, and the worker gives a mail server a minute at most between two answers. A line about a failed message in the log of the worker starts with `notify:` once, not twice.
