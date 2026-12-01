---
'@flakemetry/contracts': minor
---

`groupOtlpSpansByTrace` splits an OTLP request into its traces, `otlpTraceProblem` reports the first span of a trace that cannot map, and `assembleOtlpTrace` and `assembleOtlpRun` put the spans of one trace, from however many requests, back together in the order a batch span processor exports them and map them into a run batch. `SPAN_ATTR.traceSpanCount` names `flakemetry.trace.span_count`, the number of spans a `test.run` span says its trace holds, which `declaredSpanCount` reads.
