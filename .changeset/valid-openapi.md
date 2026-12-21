---
'@flakemetry/api': patch
---

`/openapi.json` is a valid OpenAPI 3.1 document. It had a `$defs` key at its root, which OpenAPI does not allow, so a client generator or an API gateway that checks the document first refused all of it. The shared schemas are in `components.schemas` now.
