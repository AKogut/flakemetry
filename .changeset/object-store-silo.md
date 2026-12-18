---
'@flakemetry/api': patch
---

Both compose files run the bundled object store from `pgsty/silo` `RELEASE.2026-12-07T07-00-00Z`. Before, they ran `pgsty/minio` of 2026-08-04, which is the last release under that name and misses the security fixes since then. The new image opens the volume of the old one as it is. The README of `deploy/compose` has the upgrade steps and the way back.

`FLAKEMETRY_S3_ENDPOINT` and `FLAKEMETRY_S3_PUBLIC_ENDPOINT` now work in `deploy/compose`. Before, the file set both from `ARTIFACTS_DOMAIN` and ignored the values in `.env`. `ARTIFACTS_DOMAIN` is still the default. With a store of your own, set `FLAKEMETRY_S3_ACCESS_KEY_ID` and `FLAKEMETRY_S3_SECRET_ACCESS_KEY` too, and `FLAKEMETRY_BUNDLED_STORE=0` to leave the bundled one out.

Check `.env` before you upgrade. If `FLAKEMETRY_S3_ENDPOINT` has been there without effect, the services start to use that store now. The files uploaded so far are in the bundled one, and nothing copies them.
