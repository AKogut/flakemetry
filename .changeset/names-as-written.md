---
'@flakemetry/worker': patch
'@flakemetry/api': patch
---

Names of suites, tests and files appear in Slack exactly as they are written. Before, `&`, `<` and `>` in a name had the meaning they have in Slack, and a word that starts with `@` or `#` could become a mention or a link to a channel. Long texts are cut to fit the limits of Slack, which refuses a longer message as a whole.

The same holds for Discord, for the comment on a pull request and for tracker issues. A test with a tag in its title, such as `@smoke logs in`, mentioned the GitHub or GitLab user of that name. Titles are now set as code there. An error that holds a Markdown code fence stays in one block of the issue.

An open tracker issue gets the new text with its next update. Comments and messages that were already sent stay as they are.
