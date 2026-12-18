---
'@flakemetry/worker': minor
---

Every notification names its project. Before, a message about a suite or about the AI budget did not say which project it was about, so a channel with several projects could not tell them apart. A signed webhook gets the name in a new field, `projectName`.
