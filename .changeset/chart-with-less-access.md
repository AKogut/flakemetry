---
'@flakemetry/api': minor
---

The Helm chart, now 0.1.9, runs its pods with a read-only root file system and the seccomp profile `RuntimeDefault`, so they fit a namespace that enforces the `restricted` Pod Security Standard. `/tmp` and the caches of the dashboard are `emptyDir` volumes. If a plugin of yours writes somewhere else, set `securityContext.readOnlyRootFilesystem: false`. An upgrade with `--reuse-values` keeps the old security settings.

`api`, `worker` and `web` no longer get the token of their service account, because Flakemetry does not call the Kubernetes API. An IAM role on the service account works as before. If a sidecar in these pods logs in with that token, as the one of Vault does, set `serviceAccount.automount: true` before you upgrade.

The dashboard can write its image cache in the cluster. Before, that failed with `EACCES` in its log.
