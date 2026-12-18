---
'@flakemetry/worker': patch
'@flakemetry/web': patch
---

A suite alert is sent for every project. When suites of the same name got worse in two projects on one day, a channel for the whole instance got the first alert and dropped the second. The `dedupeKey` of `suite_regressed` and `suite_slowed` now holds the project: `suite_regressed:<project>:<suite>:<day>`.

A signed webhook gets alerts about suites with any name. Before, an alert about a suite named in Cyrillic, or with any other letter outside Latin-1, was never delivered, because the name is part of the `X-Flakemetry-Delivery` header. Such characters are now percent-encoded in that header. The body has the name as it is.

Webhook addresses on hosts such as `fd.acme.com` and `fcbarcelona.com` are accepted. They were taken for private IPv6 addresses. Private addresses are still refused, now in every way to write them, when the channel is saved and again when a message is sent.

On the day of the upgrade an alert about a suite can come a second time. The worker forgets what it sent when it restarts, as before, and a receiver that remembers delivery ids sees a new id.
