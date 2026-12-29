---
'@flakemetry/cli': patch
---

`flaky`, `gate`, `quarantine` and `doctor` keep the path of `FLAKEMETRY_ENDPOINT`. With an endpoint like `https://tools.example.com/flakemetry` the uploads worked, while these commands asked `https://tools.example.com`. `doctor` also says so when the endpoint is not an http or https address.
