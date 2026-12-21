---
'@flakemetry/notify': patch
'@flakemetry/web': patch
---

The address of a webhook cannot hold a name and a password (`https://user:password@host`) any more. No message ever arrived at such an address, because a request cannot be sent to it, and each attempt wrote the whole address into the log of the worker. The dashboard refuses it now, and the page Notifications says what is wrong with one that is already stored.
