---
'@flakemetry/api': minor
---

The Helm chart, now 0.1.8, starts with an `existingSecret` that has only `database-url` and `auth-secret`. Before, the pods waited in `CreateContainerConfigError` until the Secret had all seven keys, also the S3 keys next to an IAM role, the GitHub keys next to OIDC and the AI key next to Ollama. The keys are now listed in `values.yaml` and in the deploy guide.

`ai.enabled` connects the worker to a model and no longer sets `FLAKEMETRY_AI_RCA=true`. Before, that variable won over the Policy page, so a project could not switch the analysis off. The analysis is still on by default, and a project that had switched it off on its Policy page stops being analysed with this upgrade. To force it for all projects, set `FLAKEMETRY_AI_RCA` in `worker.extraEnv` and `web.extraEnv`.

`api`, `worker` and `web` have a PodDisruptionBudget when at least two replicas are guaranteed, so a node drain takes one pod of each at a time. An upgrade with `--reuse-values` keeps the old values and gets none. `nodeSelector`, `tolerations`, `affinity` and `topologySpreadConstraints` can be set for each of them, and the first three for the migration job.

The example values leave the storage endpoints empty, as AWS S3 needs. Before, they signed uploads for `https://<bucket>.artifacts.<domain>/`, a host nobody had created. If you copied them for AWS, remove `storage.endpoint` and `storage.publicEndpoint`. For another store, set `storage.forcePathStyle: true`.

Without `auth.url` the dashboard takes the address of the request, as `auth.trustHost` says. Before, the chart passed the empty value on, and sign-in failed with `UntrustedHost`.
