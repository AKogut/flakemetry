# Data governance

Flakemetry holds test data on your behalf: runs, executions, error messages, screenshots.
This page covers the three things a data-protection agreement asks for — getting it out,
knowing how long it stays, and getting rid of it.

## Export

Every row a project holds is available as one gzipped NDJSON archive.

From the dashboard, **Data → Download export**. From automation:

```bash
curl -sSL -H "Authorization: Bearer $FLAKEMETRY_TOKEN" \
  https://flakemetry.example.com/v1/export \
  -o flakemetry-web.ndjson.gz
```

The endpoint needs a token carrying the `read` scope. An ingest token is refused.

### What the archive looks like

One JSON object per line, so a project with a million executions never has to fit in
memory on either side:

```json
{"type":"manifest","version":1,"projectId":"…","exportedAt":"2026-08-05T10:00:00.000Z","datasets":["project","run",…]}
{"type":"row","dataset":"run","data":{"id":"…","commit_sha":"abc1234",…}}
{"type":"artifact","key":"org/…/proj/…/run/…/0/shot.png","size":18244,"lastModified":"…"}
{"type":"summary","rows":184203,"artifacts":91,"counts":{"run":812,"test_execution":180440,…}}
```

Read the `summary` line first. It says how much the archive should contain, so an archive
without it is not complete.

When the database or the artifact store fails during an export, the connection is closed
before the archive ends. The download then fails in the browser, and `curl` exits with `18`.
What was saved has no `summary` line. Start the export again.

### What is left out, and why

| Left out | Reason |
| --- | --- |
| `ingest_token.token_hash` | A hash is an offline attack away from a working token. |
| `notification_channel.secret` | The webhook signing key: whoever holds it can forge deliveries. |
| `notification_channel.target` | The webhook URL or the email address. Whoever knows the URL of a Slack or Discord webhook can post to its channel. |
| `notification_channel.last_failure` | Why the last message failed. Only owners and admins see it on the page, and an archive can be made with a token, which has no role. When the last message was tried and delivered is in the archive. |
| `notification_channel.test_state`, `test_requested_at` | The note that asks the worker for a test message. |
| `audit_event` | The [audit log](/guide/team) is for owners and admins. It is in the archive that an owner or an admin downloads from the dashboard, and never in the one from `GET /v1/export`, because a token has no role. |
| `project.badge_token` | A public capability URL; rotate it rather than copy it. |
| `ingestion_job` | The [ingestion queue](#the-ingestion-queue). A run is in the archive once it is processed, and its job then holds no copy of it. |
| `data_request` | This audit log itself — a record about the tenant rather than part of it. |

An OpenTelemetry run sent in several exports is held until it is whole, so the archive also
carries `otlp_trace`, one row for each such trace and what became of it, and
`otlp_staged_span`, the spans of a run that has not finished arriving.

Artifacts are listed, not inlined: the archive carries the key, size and timestamp of every
stored object so you can fetch the bytes from your own bucket. Base64 inside an NDJSON
stream would inflate a multi-gigabyte export by a third for no gain.

A test in `packages/queries` reads `schema.prisma` and fails if a table carrying a project
id is neither exported nor explicitly excluded, so a model added later cannot quietly fall
out of the archive. It also fails when an exported column is named like a secret, a token or an
address, until somebody has decided whether it belongs in the archive.

### Every export is recorded

Each export writes a row to the audit log with who asked, when, and how much was served —
a dashboard download records the user's email, an API call records the token id. The
history is on the **Data** page. An export that failed, or that the client closed before its
end, is recorded as `failed` with the reason.

## What is stored

Credentials that a test prints in an error, such as tokens, keys, passwords and logins in URLs, are
taken out before the type, the message and the stack are stored. The same goes for the names of
steps and other spans, attributes, parameters and the names of attached files. Credentials are found
by their shape, or by the name in front of them: one that ends in `SECRET`, `KEY`, `TOKEN` or
`PASSWORD` and is followed by `=` or `:`. Names such as `primaryKey` and `cacheKey` do not count,
unless they are in capitals. Such a name also counts as an option of a command, `--password value`,
and as an XML element. The values of cookies, the password that `curl` is given with `-u`, the
signature of a signed URL and the secret part of a Slack, Discord, Teams or Telegram URL are taken
out as well. A secret that looks like an ordinary word and has no such name stays.

An attribute or a parameter that has such a name itself, or is named `authorization` or `cookie`,
loses its whole value, whatever it looks like. Parameters that lose something keep a short hash of
what they were, `test.params_hash`, so the test keeps its history and stays apart from its other
variants. The label of the test ends with the start of that hash. Whoever sees the hash can
check a guess against it, and a short or common password is guessed quickly. Give a test a name such
as `admin` as its parameter, and let it read the password from the environment.

A password that a test types into a page looks like any other text, so the Playwright reporter leaves
out everything a test fills in or types, in the names of steps and in the call log of an error:
`Fill "[hidden]" getByLabel('Password')`. Two things can still show it. An assertion that compares the
value of a field prints it, and the files Playwright attaches, such as a screenshot, a trace or
`error-context.md`, are sent as they are.

Email addresses, IP addresses and user names in home paths are kept, because they often say why a
test failed. Test titles, suites and file paths are stored as they are, because they are what a test
is known by. What a model is sent has all of these removed, as [AI root-cause
analysis](/concepts/ai-rca#what-the-model-is-sent) describes.

This applies to messages and stacks that arrive from release `v2026.12.16.2` on, and to the other
texts in the releases after `v2026.12.29`. What an earlier release stored stays as it was until
retention or a deletion removes it.

Postgres cannot store a NUL character or half of a surrogate pair. Each of them is stored as `�`,
in an error and in every other text of a run.

## Retention

Two windows and two caps, all optional, set per project on the **Policy** page or globally by
the operator:

| Setting | Environment default | What it prunes |
| --- | --- | --- |
| `executionRetentionDays` | `FLAKEMETRY_EXECUTION_RETENTION_DAYS` | Raw executions and their spans |
| `artifactRetentionDays` | `FLAKEMETRY_ARTIFACT_RETENTION_DAYS` | Objects in the artifact bucket |
| `storageMaxExecutions` | `FLAKEMETRY_STORAGE_MAX_EXECUTIONS` | The oldest raw executions beyond the count |
| `storageMaxArtifactMb` | `FLAKEMETRY_STORAGE_MAX_ARTIFACT_MB` | The oldest artifacts beyond the size |

With neither a window nor a cap, data is kept forever. The worker sweeps when it starts and every
six hours after that. When something fails for one project, for example because the bucket does not
answer, the worker logs it with the project's id and goes on with the others. Executions are pruned
first, so a bucket that is down does not hold them back.

The ways to install Flakemetry set the windows for you. The quickstart's `.env.example`, the
production compose stack and the Helm chart all keep executions and artifacts for 90 days until you
change it.

The artifact window never removes an object before the executions that point at it: an execution
linking to a screenshot that no longer exists is worse than either keeping both or dropping both.
If you set an artifact window shorter than the execution window, the execution window wins. With
an artifact window and no execution window, nothing is removed. The artifact **cap** is different:
it goes by age and size alone, so it can remove a screenshot whose execution is still there.

### The ingestion queue

A report waits in `ingestion_job`, with its errors and stacks, until the worker has processed it.
The queue is swept too, also when no window is set:

| Job | What is kept |
| --- | --- |
| Waiting or being processed | The whole report |
| Finished | Its key and a digest of its content, so the same run sent again is recognised. The report is cleared the moment the job is done. |
| Dead, after five attempts that failed | The report for 30 days, or for `executionRetentionDays` if that is shorter. After that the key, the digest and the last error. |

The dashboard lists the newest dead jobs of a project with their last error. While the report is
there, such a run can be put back in the queue, for example after an update that fixes the cause:

```sql
UPDATE ingestion_job SET status = 'pending', attempts = 0, visible_at = now()
WHERE id = '…' AND status = 'dead' AND payload IS NOT NULL;
```

Set `attempts` back to 0 as well, or the worker gives up on the run again without trying it.

Earlier releases kept the report of a finished job until the project was deleted. The first sweep
after an update clears those, 200 at a time. Postgres reuses the space they took. To give it back to the
disk, run `VACUUM FULL ingestion_job` in a quiet moment: it locks the queue while it runs.

### What outlives the executions

Daily rollups outlive the raw executions they were computed from. That is deliberate —
they carry no error text, no artifact keys and no identifiers beyond the test itself, which
is what makes long-range trends possible on a short retention window.
[Merging or splitting tests](/concepts/test-identity#confidence-and-history-re-stitching) keeps
them too.

Error signatures and their root-cause analyses outlive the executions too. An analysis is
written once per signature, on the first failure that has it, and every later failure with the
same error shows it; the model is not asked again about a signature it has already seen. So
when retention prunes the failure an analysis was written for, the analysis stays and keeps
that failure's start time, and the test page says the failure is no longer retained. Deleting
the project removes them with everything else.

## Deletion

**Data → Delete** on the project settings page. Owners only, and the project or workspace
slug has to be typed to confirm. Both checks happen on the server.

What happens, in order:

1. **Every ingest token for the scope is revoked immediately**, before anything is deleted.
   The sweep is up to a minute away and CI does not pause for a deletion request; an
   erasure racing an ingest would never converge.
2. A request is queued and the worker picks it up. Deleting a large project outlives an
   HTTP timeout, so a request that gave up halfway would leave a tenant half erased with
   nothing recording how far it got. While it waits or runs, a second request for the same
   project or workspace is refused.
3. **Artifacts are removed first.** Once the rows are gone nothing is left that says which
   object keys belonged to the tenant, so a bucket failure after the delete would strand
   them permanently. The prefix is recorded on the request, so a crash before the delete is
   only a retry.
4. The rows are deleted, cascading from the project or the workspace.
5. **The erasure verifies itself.** Every table carrying a project id — asked of the live
   database, not of a list in the source — is counted again, and the bucket prefix is
   listed again. Anything left is recorded as residue and the request is marked failed.
6. **Late uploads are removed too.** A link to upload an artifact works for 15 minutes, so
   one issued just before the tokens were revoked can still be used after the sweep. For 75
   minutes after the request the worker looks at the prefix again on every sweep, removes
   what has arrived and says so in its log.

A verified erasure means something was checked, not that a delete statement returned
without an error.

Deleting the last project keeps the workspace and its members. The Projects page still shows it, and
its owners and admins can add a project there.

### The audit record survives

The `data_request` row has no foreign key to the tenant it describes, on purpose: a cascade
would delete the evidence along with the data. The subject name and artifact prefix are
copied into the record when the request is made, because afterwards there is nothing left
to read them from.

### What deletion does not cover

Deleting a project or a workspace does not delete **user accounts**. A user is a person who
may belong to several workspaces; removing one of them is not consent to remove the person.
Their sessions, accounts and RCA feedback are removed when the user record is, which today
is a database operation rather than a dashboard button.
