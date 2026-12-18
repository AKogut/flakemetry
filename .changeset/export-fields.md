---
'@flakemetry/api': patch
'@flakemetry/web': patch
---

The project export leaves out the address of a notification channel, which is a webhook URL or an email address. The other fields of the channel stay in the archive.

The audit log is in the archive that an owner or an admin downloads from the dashboard. A member or a viewer gets the archive without it, and so does `GET /v1/export`, because a token has no role. This is the rule that the audit log page has.

The first line of an archive names the datasets it has. Archives downloaded with an earlier version still have both.
