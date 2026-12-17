# @flakemetry/worker

## 0.1.4

### Patch Changes

- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/contracts@1.1.0
  - @flakemetry/ai@0.0.13
  - @flakemetry/core@1.1.1
  - @flakemetry/db@0.0.2
  - @flakemetry/plugin-host@0.0.9
  - @flakemetry/queries@0.0.13
  - @flakemetry/storage@0.0.12

## 0.1.3

### Patch Changes

- Updated dependencies [5f3d3f8]
- Updated dependencies [6840e11]
  - @flakemetry/core@1.1.0
  - @flakemetry/ai@0.0.12
  - @flakemetry/db@0.0.1
  - @flakemetry/queries@0.0.12

## 0.1.2

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/core@1.0.0
  - @flakemetry/ai@0.0.11
  - @flakemetry/plugin-host@0.0.8
  - @flakemetry/queries@0.0.11
  - @flakemetry/storage@0.0.11

## 0.1.1

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/ai@0.0.10
  - @flakemetry/core@0.4.2
  - @flakemetry/plugin-host@0.0.7
  - @flakemetry/queries@0.0.10
  - @flakemetry/storage@0.0.10

## 0.1.0

### Minor Changes

- 47937b0: A run that an OpenTelemetry SDK exports in several requests is stored whole. `POST /v1/traces` used to treat each request as a run: one without the `test.run` span was refused with `400`, and the one carrying it was stored with only its own cases. The API now holds spans by project and trace id, answers each export with `200`, and drops a span id it already holds, so a retried export adds nothing. The worker assembles a trace into one batch once its `test.run` span has arrived and either it has the spans the run span declares in `flakemetry.trace.span_count` or 15 seconds have passed, and processes it as it would a single export. A span that arrives after that is refused in the OTLP partial success with the reason, and a trace whose run span never arrives is expired 6 hours after its last span. The runs page lists both, beside the batches that failed every retry. `FLAKEMETRY_OTLP_GRACE_MS` and `FLAKEMETRY_OTLP_EXPIRY_MS` set the two times on the worker, and `FLAKEMETRY_MAX_STAGED_SPANS` bounds the spans the API holds, answering `503` with `Retry-After` past it.

### Patch Changes

- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0
  - @flakemetry/ai@0.0.9
  - @flakemetry/core@0.4.1
  - @flakemetry/plugin-host@0.0.6
  - @flakemetry/queries@0.0.9
  - @flakemetry/storage@0.0.9

## 0.0.9

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/core@0.4.0
  - @flakemetry/ai@0.0.8
  - @flakemetry/plugin-host@0.0.5
  - @flakemetry/queries@0.0.8
  - @flakemetry/storage@0.0.8

## 0.0.8

### Patch Changes

- 4404d51: A tracker issue for a flaky test now carries the root-cause analysis the test page shows for its latest failure, so a repeat failure gets the analysis written for the first failure with the same error. The issue says which failure that was and when, and whether the analysis came from a language model or was taken from a known issue. An open issue that shows no analysis is also updated once one exists, not only when the score moves, so issues filed before this change get theirs on the next sweep.

## 0.0.7

### Patch Changes

- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/ai@0.0.7
  - @flakemetry/core@0.3.1
  - @flakemetry/plugin-host@0.0.4
  - @flakemetry/queries@0.0.7
  - @flakemetry/storage@0.0.7

## 0.0.6

### Patch Changes

- Updated dependencies [cd650e8]
- Updated dependencies [a39cda2]
- Updated dependencies [52c2efa]
- Updated dependencies [6d1a75e]
- Updated dependencies [be44ef1]
- Updated dependencies [29227ef]
- Updated dependencies [ecf9da1]
- Updated dependencies [2621169]
- Updated dependencies [e537939]
- Updated dependencies [5644555]
- Updated dependencies [3b96511]
- Updated dependencies [d067b41]
- Updated dependencies [a8c2e78]
- Updated dependencies [8266a7b]
  - @flakemetry/contracts@0.5.0
  - @flakemetry/core@0.3.0
  - @flakemetry/ai@0.0.6
  - @flakemetry/plugin-host@0.0.3
  - @flakemetry/queries@0.0.6
  - @flakemetry/storage@0.0.6

## 0.0.5

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/core@0.2.0
  - @flakemetry/ai@0.0.5
  - @flakemetry/plugin-host@0.0.2
  - @flakemetry/queries@0.0.5
  - @flakemetry/storage@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [63cd348]
- Updated dependencies [6f71e52]
- Updated dependencies [49cb6b1]
- Updated dependencies [2d07cc2]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/notify@0.1.0
  - @flakemetry/core@0.1.3
  - @flakemetry/ai@0.0.4
  - @flakemetry/plugin-host@0.0.1
  - @flakemetry/queries@0.0.4
  - @flakemetry/storage@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/ai@0.0.3
  - @flakemetry/core@0.1.2
  - @flakemetry/queries@0.0.3
  - @flakemetry/storage@0.0.3

## 0.0.2

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/ai@0.0.2
  - @flakemetry/core@0.1.1
  - @flakemetry/queries@0.0.2
  - @flakemetry/storage@0.0.2

## 0.0.1

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
  - @flakemetry/core@0.1.0
  - @flakemetry/ai@0.0.1
