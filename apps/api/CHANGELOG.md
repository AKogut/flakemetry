# @flakemetry/api

## 0.0.7

### Patch Changes

- 5d5715a: A request with a missing or wrong token no longer reaches the database without a limit. An address that has had 100 requests refused with `401` in a minute is refused with `429` and `Retry-After` until that minute is over, before its token is looked up. Every address also has a ceiling of 10,000 requests a minute on the authenticated routes. `/health`, the badges and `/openapi.json` are outside both. `FLAKEMETRY_TRUST_PROXY` tells the API which proxies to believe about the client's address: `deploy/compose` sets it for Caddy and the Helm chart sets it through `api.trustProxy`. A malformed value, including a hop count, stops the API at startup.
- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/plugin-host@0.0.4
  - @flakemetry/queries@0.0.7
  - @flakemetry/storage@0.0.7

## 0.0.6

### Patch Changes

- Updated dependencies [cd650e8]
- Updated dependencies [a39cda2]
- Updated dependencies [52c2efa]
- Updated dependencies [be44ef1]
- Updated dependencies [29227ef]
- Updated dependencies [2621169]
- Updated dependencies [e537939]
- Updated dependencies [3b96511]
- Updated dependencies [d067b41]
- Updated dependencies [8266a7b]
  - @flakemetry/contracts@0.5.0
  - @flakemetry/plugin-host@0.0.3
  - @flakemetry/queries@0.0.6
  - @flakemetry/storage@0.0.6

## 0.0.5

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/plugin-host@0.0.2
  - @flakemetry/queries@0.0.5
  - @flakemetry/storage@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [63cd348]
- Updated dependencies [49cb6b1]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/plugin-host@0.0.1
  - @flakemetry/queries@0.0.4
  - @flakemetry/storage@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/queries@0.0.3
  - @flakemetry/storage@0.0.3

## 0.0.2

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/queries@0.0.2
  - @flakemetry/storage@0.0.2

## 0.0.1

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
  - @flakemetry/queries@0.0.1
