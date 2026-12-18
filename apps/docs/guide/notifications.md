# Notifications

Flakemetry can tell you when a test turns flaky, when one is quarantined or released, when root-cause analysis finishes, when a suite regresses or slows down, and when the AI budget runs out. It posts to Discord, Slack, email, and [signed webhooks](/guide/webhooks).

## Discord

1. In Discord, open **Server Settings → Integrations → Webhooks → New Webhook**, choose the channel and copy the webhook URL.
2. In Flakemetry, open **Notifications** on the project, add a channel of kind **Discord** and paste the URL. Leave the events unticked to get all of them.

The next event for that project posts to the channel. To send every project on the instance to one channel, set the variable on the worker instead:

```bash
FLAKEMETRY_DISCORD_WEBHOOK=https://discord.com/api/webhooks/...
FLAKEMETRY_DASHBOARD_URL=https://flakemetry.example.com
```

`FLAKEMETRY_DASHBOARD_URL` is what makes a message link back to the test. Without it the message has no link.

A webhook URL is a secret: anyone who has it can post to that channel.

The URL must be https, and its host must resolve to public addresses only. Redirects are not followed. The same [checks](/guide/webhooks#what-we-do-before-sending) apply to every kind of webhook, so a chat server that only your private network can reach gets no messages. The worker's log says why.

Names of suites, tests and files are shown as they are written, in Discord and in Slack. There are two exceptions: a name longer than 300 characters is cut, and a backtick is shown as an apostrophe where the name is set as code.

Messages never ping anyone. A test title containing `@everyone` is shown as text.

## Without a server

A suite with no Flakemetry instance can still report to Discord. `flakemetry discord` reads the result files of one run and posts one message about it, straight from CI:

```yaml
- name: Report to Discord
  if: always()
  env:
    FLAKEMETRY_DISCORD_WEBHOOK: ${{ secrets.FLAKEMETRY_DISCORD_WEBHOOK }}
  run: >-
    npx @flakemetry/cli discord --title "Nightly regression"
    --suite "Web=results/web" --suite "iOS=results/ios"
```

`if: always()` matters: the step should run above all when the tests failed. See [the command](/guide/cli#flakemetry-discord-files) for its options and what the message holds. The events below need a worker, so this message has none of them.

## In code

Channels can live in `flakemetry.yml` next to your tests, and the reporter syncs them on each run:

```yaml
notifications:
  channels:
    - kind: discord
      target: https://discord.com/api/webhooks/...
      events: [flaky_detected, suite_regressed]
```

They appear read-only on the Notifications page. Do not commit a webhook URL to a public repository.

## Which events

| Event | Sent when |
| --- | --- |
| `flaky_detected` | A test becomes a quarantine candidate |
| `quarantine_changed` | A test is quarantined or released |
| `rca_ready` | Root-cause analysis finished for a failure signature that had none |
| `suite_regressed` | A suite's fail rate rose above its baseline |
| `suite_slowed` | A suite's average duration rose above its baseline |
| `ai_budget_spent` | The daily AI token budget is used up |

The same event is sent at most once per channel in a six-hour window, and `ai_budget_spent` once a day. Delivery is best-effort: a failed send is written to the worker log and not retried.
