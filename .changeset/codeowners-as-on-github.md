---
'@flakemetry/core': patch
---

CODEOWNERS now gives the same owners as on GitHub. A folder without a `/` at the end, such as `/tests/checkout`, covers its files, a line without owners takes away the owners set above it, a note after `#` is no longer read as an owner, and `\ ` stands for a space in a path. Files with GitLab sections work too: each section gives its own owners, and a line without owners takes the defaults of its section. A rule from `parseCodeowners` now has `path` in place of `regex`; read owners with `matchCodeowners`.
