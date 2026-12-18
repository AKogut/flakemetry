---
'@flakemetry/core': patch
'@flakemetry/cli': patch
'@flakemetry/api': patch
'@flakemetry/worker': patch
---

A private key in an error is taken out before the error is stored, sent to a model or posted to a chat: PKCS #8, RSA, EC, OpenSSH and PGP keys, in plain text and in JSON, also when the text was cut off before the key ends. Public keys and certificates stay.
