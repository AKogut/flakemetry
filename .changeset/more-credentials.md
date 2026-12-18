---
'@flakemetry/core': patch
'@flakemetry/cli': patch
'@flakemetry/api': patch
'@flakemetry/worker': patch
---

More kinds of credentials are taken out of an error before it is stored, sent to a model or posted to Discord. Before, these stayed as they were: `AWS_SECRET_ACCESS_KEY=…`, OpenAI project keys, Slack tokens, fine-grained GitHub tokens, GitLab tokens, a password in a URL without a user, and `Authorization: Basic …`. Now they go, and so does the value of any name that ends in `SECRET`, `KEY`, `TOKEN` or `PASSWORD` and is followed by `=` or `:`. A quoted value goes as a whole, where before only its first word did.

Less of the ordinary text is cut. `token: undefined` and `password: must be at least 8 characters` stay as they are now, and names such as `primaryKey` and `cacheKey` do not count.

An error whose cleaned text changes gets a new signature once. Its next failure then starts a new group and may be analysed again. Errors that are already stored are not cleaned again.

A very long word in an error no longer holds up the worker. Before, the time grew with the square of its length.
