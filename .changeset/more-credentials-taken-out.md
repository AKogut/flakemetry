---
'@flakemetry/core': patch
---

More credentials are taken out of an error before it is stored or shown: tokens of npm, Stripe, Google,
SendGrid, Hugging Face, DigitalOcean, Shopify, PyPI, Docker, Atlassian and Linear, the secret part of
Slack, Discord, Teams and Telegram URLs, signatures of signed URLs, a token used as the user of a URL,
the values of cookies, passwords given to `curl` or as an option such as `--password value`, XML
elements named after a secret, and tokens that colour codes split. An error that holds one of these can
get another signature than before. Text without any sign of a credential is passed over much faster.
