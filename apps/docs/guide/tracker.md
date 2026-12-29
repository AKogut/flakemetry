# Tracker issues for flakes

Detection used to end in a notification. Notifications are ephemeral — they fire once, they
are not assignable, and nothing reflects it when the test recovers. A confirmed flake needs a
durable home.

With this on, a test that stays flaky earns exactly one issue, which Flakemetry keeps up to
date and closes itself when the test comes back.

## Turning it on

Two things are required, and the feature stays completely inert until both are present. An
instance without credentials must never half-file a ticket.

1. **A token on the instance.** `FLAKEMETRY_TRACKER_TOKEN` — for GitHub, a fine-grained PAT
   with **Issues: read and write** on the repositories your projects point at.
2. **A repository on the project.** Settings → Policy → Repository, as `owner/name` for GitHub or `gitlab:group/name` for GitLab, where subgroups are fine: `gitlab:group/subgroup/name`.

Then set **Open tracker issues for flakes** to *On* in the same page.

### GitLab

Use a project or group access token, or a personal one, with the **api** scope and at least the Reporter role, as `FLAKEMETRY_TRACKER_TOKEN`. Closing and reopening issues needs Reporter or above.

On a self-managed instance, set the host on the worker:

```bash
FLAKEMETRY_TRACKER_GITLAB_URL=https://gitlab.acme.com
```

The host is set by whoever runs Flakemetry and not on the project, because the token belongs to the whole instance. Anyone who can edit a project must not be able to send it somewhere else.

One instance holds one tracker token, so its projects file into one provider unless the token is valid for both.

## When an issue is opened

When a test has been continuously flaky for **Days flaky before opening an issue** (default 3).

Persistence is measured from the start of the current flaky spell, not from the last failure.
A test that flakes, recovers, and flakes again has not been broken for a week, and filing as
though it had would be wrong in the direction of noise.

Deduplication is by **test identity**, not by run — so a rename or a file move does not
produce a second ticket, for the same reason the [test identity](/concepts/test-identity)
survives refactors. The database enforces one issue per test rather than trusting the sweep
to remember.

You can run as many workers as you like. One of them at a time sweeps a project, and the others
leave that project alone until the next hour.

Before it files an issue, the sweep looks for one it filed earlier and could not record, because
the worker was stopped or the answer never arrived. It asks for the issues with the `flaky-test`
label that were created since the test became flaky, and looks for a hidden line in the text that
names the test. When there is such an issue, Flakemetry goes on with it. So keep the label, and
the hidden lines at the top of the text.

## What the issue contains

The evidence, not a link to it — whoever picks the ticket up should not need a dashboard
account to know what they are looking at:

- the flaky score and why it is scored that way, in reason codes
- a flake-rate sparkline over the last 14 days
- the most recent failure message
- the root-cause analysis of that failure's error, when one exists. It is the one the test page
  shows, so a repeat failure carries the analysis written for the first failure with the same
  error, with a line saying which failure that was and when. A last line says whether the
  analysis came from a language model or was taken from a known issue.
- the owners from CODEOWNERS, where a handle or an email address tells its owner and any other text is shown as it is written
- a dashboard link, when `FLAKEMETRY_DASHBOARD_URL` is set

The title has the name of the test, its parameters and its suite. GitHub and GitLab limit the length
of a title, so a very long name or suite is cut there with `…`. The issue itself has both in full.

## While it is open

The sweep runs hourly. It looks at every test with an open issue, whatever its score, and at the 200
flakiest tests without one. One sweep makes at most 20 changes in a project. It closes, reopens and
files issues first and then updates texts, the issue that waited longest first. The rest follows in
the next sweep.

It updates the issue body when the score has moved materially, or when
the body shows no root-cause analysis and there is one now, because the latest failure's error
was analysed after the issue was filed. An analysis that replaces one the body already shows
waits for the next score move: a cluster tracked as a known issue gets a new explanation with
every later run, and a test failing with two analysed errors alternates between them. It
deliberately does *not* comment every hour — an issue that updates itself sixty times a week
is one nobody reads.

## When the repository changes

An issue belongs to the repository it was filed in. After you set another repository on the project, Flakemetry leaves the old issues as they are and files new ones in the new repository for the tests that are still flaky. Close the old ones yourself.

A renamed repository is not another one: its issues have the hidden line that names the test, so Flakemetry goes on with them. GitHub answers for the old name with a redirect, and Flakemetry follows it, because it stays on the same server. The token never goes to another server: when `FLAKEMETRY_TRACKER_GITLAB_URL` leads to one, over `http` instead of `https` for example, the worker's log names the server it was sent to. Set the variable to that address.

When somebody deletes an issue on GitHub, a test that is still flaky gets a new one. To stop the issue of one test, close it instead.

## When the test recovers

After **Days stable before closing it** (default 7) the issue is closed with a comment.

If the test flakes again, the **same issue reopens** rather than a new one being filed, so
the history of a recurring flake stays in one place.

## When tests are merged

When you [merge two tests](/concepts/test-identity#confidence-and-history-re-stitching), one issue
goes on for both. If only one of them had an issue, the remaining test takes it over. If both had
one, the issue of the remaining test goes on, and the next sweep closes the other with a comment that
links to it. The exception is a remaining test whose issue is closed while the other one is open:
then the open issue goes on, so the people who follow it keep getting the news.

Undoing the merge gives each test its own issue back. One that was closed because of the merge
reopens when its test is flaky again, under the same rules as any other issue.

## Other trackers

The provider is behind an interface with two implementations, GitHub and GitLab, so another one,
such as Jira, can follow without touching the decision logic. That logic is pure and separate on
purpose: a sweep that reasons about tickets while also talking to an API files duplicates the
first time a request half-fails.
