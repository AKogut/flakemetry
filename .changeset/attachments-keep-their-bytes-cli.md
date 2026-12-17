---
'@flakemetry/cli': patch
---

`flakemetry upload` sends every attachment of a test, also when several have the same name. Before, the first was uploaded twice and the others never. An attachment the reporter has already sent is no longer overwritten by another one with its name. The GitHub Action does the same.
