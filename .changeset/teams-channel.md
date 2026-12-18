---
'@flakemetry/contracts': minor
'@flakemetry/worker': minor
'@flakemetry/web': minor
'@flakemetry/api': minor
---

Notifications go to Microsoft Teams. Create a webhook with **Workflows** in the channel, then add a channel of kind **Microsoft Teams** on the Notifications page, or `kind: teams` in `flakemetry.yml`. Before, a Teams channel needed a relay of your own behind a signed webhook.

- The message is a card with the event, its details and a button that opens the test or the suite. Test names and reasons are shown as they were written, so nothing in them turns into a link.
- `kind: teams` in `flakemetry.yml` needs a server, a reporter and a CLI from this release. Older ones refuse the kind.
