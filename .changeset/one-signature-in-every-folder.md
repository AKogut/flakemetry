---
'@flakemetry/core': minor
'@flakemetry/worker': minor
---

The same failure has the same signature in every checkout folder, on Linux, macOS and Windows. Before, the folder was a part of it, so a project that runs on two CI providers, or on a runner that changed its folder, paid for the analysis of one failure twice.

A stored signature moves to the new form when its failure comes back, and keeps its count, its cluster and its analysis. Where one failure already has two stored signatures, the first one that comes back goes on, and the other one stays with its history. Workers of an older version store the old form, so update all of them together.
