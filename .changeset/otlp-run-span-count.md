---
'@flakemetry/sdk': minor
---

`emitRunSpans` sets `flakemetry.trace.span_count` on the `test.run` span to the number of spans it emits for the run, the run span included. The API stores a run as soon as it has that many of its spans, so a run the reporters send in one request is stored at once instead of after the 15 seconds the API waits for the rest of a run without the count.
