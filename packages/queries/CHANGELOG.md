# @flakemetry/queries

## 0.0.15

### Patch Changes

- 5207e32: The tracker no longer changes issues it did not file.
  
  It knew an issue by its number only. After a project got another repository, the next sweep took the issue with the same number there, put its own text into it, and closed it when the test recovered. The worker now checks that an issue is in the repository of the project, or has the hidden line that names the test. It leaves any other issue alone and files a new one for a test that is still flaky.
  
  An issue that was deleted on GitHub made every sweep fail for its test. The test gets a new issue now.
- Updated dependencies [2ce9b07]
- Updated dependencies [a092c95]
- Updated dependencies [6136295]
- Updated dependencies [98a45e3]
- Updated dependencies [967d549]
- Updated dependencies [6cbe4c3]
- Updated dependencies [6a3c9b2]
- Updated dependencies [07205ae]
- Updated dependencies [3dc2d2b]
- Updated dependencies [b720e38]
- Updated dependencies [38098f9]
- Updated dependencies [ae0bff2]
- Updated dependencies [b720e38]
- Updated dependencies [bd1be36]
  - @flakemetry/contracts@1.3.0
  - @flakemetry/core@1.3.0
  - @flakemetry/ai@0.0.15
  - @flakemetry/db@0.0.4

## 0.0.14

### Patch Changes

- Updated dependencies [dd6d7b2]
- Updated dependencies [e4eb87d]
- Updated dependencies [403ede2]
  - @flakemetry/contracts@1.2.0
  - @flakemetry/core@1.2.0
  - @flakemetry/ai@0.0.14
  - @flakemetry/db@0.0.3

## 0.0.13

### Patch Changes

- Updated dependencies [4e997e7]
- Updated dependencies [9dc9c98]
- Updated dependencies [5e69149]
  - @flakemetry/contracts@1.1.0
  - @flakemetry/ai@0.0.13
  - @flakemetry/core@1.1.1
  - @flakemetry/db@0.0.2

## 0.0.12

### Patch Changes

- Updated dependencies [5f3d3f8]
- Updated dependencies [6840e11]
  - @flakemetry/core@1.1.0
  - @flakemetry/ai@0.0.12
  - @flakemetry/db@0.0.1

## 0.0.11

### Patch Changes

- Updated dependencies [d3f1991]
  - @flakemetry/contracts@1.0.0
  - @flakemetry/core@1.0.0
  - @flakemetry/ai@0.0.11

## 0.0.10

### Patch Changes

- Updated dependencies [bffa17f]
- Updated dependencies [8c32aa8]
- Updated dependencies [851ae3e]
- Updated dependencies [08de3ca]
  - @flakemetry/contracts@0.9.0
  - @flakemetry/ai@0.0.10
  - @flakemetry/core@0.4.2

## 0.0.9

### Patch Changes

- Updated dependencies [47937b0]
  - @flakemetry/contracts@0.8.0
  - @flakemetry/ai@0.0.9
  - @flakemetry/core@0.4.1

## 0.0.8

### Patch Changes

- Updated dependencies [9b59216]
- Updated dependencies [9b5fce1]
  - @flakemetry/contracts@0.7.0
  - @flakemetry/core@0.4.0
  - @flakemetry/ai@0.0.8

## 0.0.7

### Patch Changes

- Updated dependencies [56bc190]
- Updated dependencies [d6be269]
- Updated dependencies [c904d7b]
  - @flakemetry/contracts@0.6.0
  - @flakemetry/ai@0.0.7
  - @flakemetry/core@0.3.1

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

## 0.0.5

### Patch Changes

- Updated dependencies [4667bbd]
  - @flakemetry/contracts@0.4.0
  - @flakemetry/core@0.2.0
  - @flakemetry/ai@0.0.5

## 0.0.4

### Patch Changes

- Updated dependencies [63cd348]
- Updated dependencies [49cb6b1]
- Updated dependencies [2d07cc2]
- Updated dependencies [9cf5e92]
- Updated dependencies [674ddb3]
- Updated dependencies [cd50173]
- Updated dependencies [cd52503]
- Updated dependencies [2682df5]
- Updated dependencies [eae093b]
  - @flakemetry/contracts@0.3.0
  - @flakemetry/core@0.1.3
  - @flakemetry/ai@0.0.4

## 0.0.3

### Patch Changes

- Updated dependencies [09519db]
- Updated dependencies [a04f9f7]
  - @flakemetry/contracts@0.2.1
  - @flakemetry/ai@0.0.3
  - @flakemetry/core@0.1.2

## 0.0.2

### Patch Changes

- Updated dependencies [6c2680d]
  - @flakemetry/contracts@0.2.0
  - @flakemetry/ai@0.0.2
  - @flakemetry/core@0.1.1

## 0.0.1

### Patch Changes

- Updated dependencies [b2a2d3d]
  - @flakemetry/contracts@0.1.0
