# Webhooks

A signed HTTP POST to your own endpoint for each of the six
[events](/guide/notifications#which-events): a test turned flaky, a quarantine changed, a
root-cause analysis is ready, a suite regressed or slowed down, the AI budget ran out. Add one under
**Settings → Notifications** with kind **Signed webhook**. With no events ticked it gets all of
them. It also gets a [test](#the-test-message) when an owner or an admin asks for one.

## The request

The body is JSON:

```json
{
  "event": "flaky_detected",
  "type": "flaky_detected",
  "projectId": "0b0c3f6e-5a5e-4b0e-9a53-0d1f0d7c1c11",
  "projectName": "Web shop",
  "heading": "New flaky test detected",
  "summary": "`auth › logs in` is now flaky (score 0.82)",
  "url": "https://flakemetry.example.com/projects/0b0c…/tests/5d2e…",
  "fields": [
    { "label": "Suite", "value": "auth" },
    { "label": "File", "value": "e2e/login.spec.ts" },
    { "label": "Score", "value": "0.82" }
  ],
  "dedupeKey": "flaky_detected:5d2e…"
}
```

| Field | Contents |
| --- | --- |
| `event`, `type` | The event's name, twice: both hold the same value. `channel_test` is a [test](#the-test-message), not an event |
| `projectId` | The project it happened in |
| `projectName` | The name of the project when the event was sent. It is missing when the name could not be read |
| `heading`, `summary` | The text a chat channel would show. `summary` is Markdown, and the names in it are set as code |
| `url` | The page to open, or `null` when `FLAKEMETRY_DASHBOARD_URL` is not set. `ai_budget_spent` has none |
| `fields` | Details as label and value pairs, in plain text. Some events have none |
| `dedupeKey` | What the event is about. The same event about the same test or signature has the same key. For a suite the key holds the project, the suite and the day, for the budget the project and the day |
| `dedupeWindowMs` | Only in `ai_budget_spent`: how long the same key is not sent again, in milliseconds |
| `count` | Only in a request about [many events](#many-events-in-one-request): how many they are |

`heading`, `summary` and `fields` are written for people, so their wording can change. Build on
`event`, `projectId` and `url`.

## Many events in one request

When a run has more than ten events of one kind for a channel, they come as one request. `count` says
how many they are, `heading` has the number, `summary` has the first five on a line each, `url` is a
page for all of them, and `fields` is missing. The `dedupeKey` is that of the first event with the
number of the others after it, such as `flaky_detected:5d2e…+299`.

A receiver that opens a ticket for each event should look for `count` and read the tests from the
[read API](/reference/api).

## The test message

**Send test** on the page Notifications sends a request with the event `channel_test`, in the body
and in `X-Flakemetry-Event`. It is signed like every other delivery, so it checks your address and
your signature code at once.

```json
{
  "event": "channel_test",
  "type": "channel_test",
  "projectId": "0b0c3f6e-5a5e-4b0e-9a53-0d1f0d7c1c11",
  "projectName": "Web shop",
  "heading": "Test message",
  "summary": "This is only a test of a notification channel of `Web shop`. …",
  "url": "https://flakemetry.example.com/projects/0b0c…/settings/notifications",
  "dedupeKey": "channel_test:2026-12-21T10:33:35.776Z"
}
```

Answer it with a `2xx` status and do nothing else. Nothing happened to a test in your project, so do
not open a ticket or page anyone. A channel gets it whatever events it takes. The `dedupeKey` holds
the time of the request, so every test has a key of its own.

## Verifying a delivery

Every request carries three headers:

| Header | Contents |
| --- | --- |
| `X-Flakemetry-Event` | The event's name, as in the body |
| `X-Flakemetry-Delivery` | The channel and the `dedupeKey`. A character outside ASCII is percent-encoded, because a header cannot hold it |
| `X-Flakemetry-Signature` | `t=<unix seconds>,v1=<hex hmac>` |

The signature is HMAC-SHA256 over `` `${timestamp}.${rawBody}` `` using the secret shown
beside the channel.

**Verify it, and verify it correctly.** An endpoint that trusts an unverified body is an
endpoint anyone can post to.

```js
import { createHmac, timingSafeEqual } from 'node:crypto'

const TOLERANCE_SECONDS = 300

export const isGenuine = (secret, header, rawBody) => {
  const parts = Object.fromEntries(header.split(',').map((p) => p.split('=')))
  const age = Math.abs(Math.floor(Date.now() / 1000) - Number(parts.t))
  if (!Number.isFinite(age) || age > TOLERANCE_SECONDS) return false

  const expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest('hex')
  const a = Buffer.from(expected)
  const b = Buffer.from(parts.v1 ?? '')
  return a.length === b.length && timingSafeEqual(a, b)
}
```

Two things that are easy to get wrong:

- Sign the **raw** body, not a re-serialised object. `JSON.parse` then `JSON.stringify` can
  reorder keys and the signature will not match.
- Compare in **constant time**. A plain `===` on a signature leaks it a byte at a time to
  anyone who can measure the response.

The timestamp is inside what the signature covers, so checking its age gives replay
protection. Without that check, a captured request stays valid forever.

`X-Flakemetry-Delivery` does not tell one delivery from another for good. When a test turns flaky
again a month later, the header has the same value. A receiver that remembers ids should forget them
after the [six-hour window](/guide/notifications#which-events).

## What we do before sending

The address is arbitrary and typed by a user, which is exactly the shape of a
server-side request forgery. So, for this kind and for Slack, Discord and Teams URLs alike:

- **https only.** No plaintext, and no other schemes.
- **The hostname must resolve to a public address.** Rejecting names that *look* internal is
  not enough: a perfectly ordinary hostname can resolve to `169.254.169.254` and reach the
  cloud metadata service. Every resolved address is checked, not just the first — a name
  answering with one public and one private address would otherwise be a coin toss.
- **The request goes to the address that was checked.** The name is looked up once, so an answer that
  changes a moment later (DNS rebinding) has no effect. The certificate must still be valid for the
  hostname. The worker connects by itself, so a proxy from `HTTPS_PROXY` is not used here.
- **Public means reachable from the whole internet.** Loopback, private and link-local addresses
  are refused, and so are the ranges kept for documentation, benchmarks, multicast, broadcast and
  future use. IPv6 addresses that stand for an IPv4 one are refused too, 6to4, Teredo and
  `64:ff9b:1::/48` among them. Only `::ffff:0:0/96` and `64:ff9b::/96` are accepted, and only when
  the IPv4 address inside is public. The same holds for an address written in the URL.
- **Redirects are never followed.** A `302` to an internal address would defeat every check
  above, and no legitimate receiver needs one.
- **Eight second timeout.** It covers the name lookup, the connection and the answer. A receiver that
  never answers must not hold the worker.
- **A limit at once.** A worker has at most 20 deliveries on their way, five of one project. The others
  wait for their turn.
- Response bodies are truncated and never parsed.

::: warning What this does not cover
A public address is accepted, whoever it belongs to. If a service of yours has one and trusts requests
that come from the worker's network, egress-filter the worker rather than relying on this alone.
:::

## The secret

Generated server-side when the channel is created, never taken from the form: a secret the
caller chooses is one the caller can forge deliveries with.

It is stored in the clear, because signing needs the secret itself — unlike an ingest token it
cannot be hashed. Owners and admins see it on the Notifications page. Members and viewers see the
kind of a channel, its events, the host it goes to and whether the last message arrived. To rotate,
delete the channel and add it again.

A webhook channel with no secret is **not delivered to** at all. Sending unsigned would be
worse than not sending: the receiver would have no way to tell the request came from here.

## Retries

A failed delivery is logged, [shown on the page Notifications](/guide/notifications#does-it-arrive) and
not retried. Deduplication already suppresses repeats of the
same event within the dedupe window, so a receiver that was briefly down misses that event
rather than being flooded when it returns. If you need at-least-once delivery, poll the
[read API](/reference/api) instead — it is the durable source.
