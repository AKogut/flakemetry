# Notifications

Flakemetry can tell you when a test turns flaky, when one is quarantined or released, when root-cause analysis finishes, when a suite regresses or slows down, and when the AI budget runs out. It posts to Discord, Slack, Microsoft Teams, email, and [signed webhooks](/guide/webhooks).

## Discord

1. In Discord, open **Server Settings → Integrations → Webhooks → New Webhook**, choose the channel and copy the webhook URL.
2. In Flakemetry, open **Notifications** on the project, add a channel of kind **Discord** and paste the URL. Leave the events unticked to get all of them.
3. Press **Send test** next to the channel. The page shows within seconds [whether the message arrived](#does-it-arrive).

The next event for that project posts to the channel. To send every project on the instance to one channel, set the variable on the worker instead:

```bash
FLAKEMETRY_DISCORD_WEBHOOK=https://discord.com/api/webhooks/...
FLAKEMETRY_DASHBOARD_URL=https://flakemetry.example.com
```

`FLAKEMETRY_DASHBOARD_URL` is what makes a message link back to the test. Without it the message has no link.

A webhook URL is a secret: anyone who has it can post to that channel.

The URL must be https, must not hold a name or a password (`https://user:password@…`), and its host must resolve to public addresses only. Redirects are not followed. The same [checks](/guide/webhooks#what-we-do-before-sending) apply to every kind of webhook, so a chat server that only your private network can reach gets no messages. The page says why.

Names of suites, tests and files are shown as they are written, in Discord and in Slack. There are two exceptions: a name longer than 300 characters is cut, and a backtick is shown as an apostrophe where the name is set as code.

Messages never ping anyone. A test title containing `@everyone` is shown as text.

## Microsoft Teams

Teams takes messages through a workflow. The older Office 365 connectors, with addresses under `webhook.office.com`, are retired, so a new channel needs a workflow.

1. In Teams, open **More options (...)** next to the channel and choose **Workflows**.
2. Choose the template **Send webhook alerts to a channel**. Check the account, the team and the channel, then save.
3. Copy the webhook URL that Teams shows. It starts with `https://` and is several hundred characters long. Take all of it: the part after `sig=` is the key.
4. In Flakemetry, open **Notifications** on the project, add a channel of kind **Microsoft Teams** and paste the URL.

The message is a card with the event, the test or suite it is about and a button that opens it in the dashboard. The button needs `FLAKEMETRY_DASHBOARD_URL` on the worker, as above. Names and reasons are shown as they were written: a test title with `**` or `[text](url)` in it does not turn into bold text or a link.

Three things to know about workflows:

- **A workflow belongs to the person who made it.** When that person leaves the organization, it has no owner and can stop. Add a second owner in Power Automate.
- **An accepted message is not yet a posted one.** The workflow answers `202` and posts the card afterwards. When the page says **Delivered** but the channel stays empty, look at the run history of the workflow.
- **The URL is the only protection.** Keep the trigger open to anyone with the URL: Flakemetry sends no Microsoft sign-in, so a workflow limited to people of your organization refuses the message.

## Does it arrive?

The page **Notifications** shows for each channel when the last message was delivered, or that the last one failed. Everybody who can open the page sees that a channel fails. Only owners and admins see the reason, such as `the server answered 404` or `no SMTP settings on the worker`. The reason never holds the address, a secret or the text of the answer. When no connection could be made, it only says `the connection failed`; the worker's log says why.

Owners and admins can press **Send test** next to a channel. The worker sends the test, as it sends every other message, so it goes out from the same network and with the same mail settings. The page updates by itself.

- The message is called **Test message**, says that it is only a test and names the project.
- It goes out whatever events the channel takes, and as often as you ask. The limit is one test in ten seconds for a channel.
- Each test is sent once, also when several workers run. When a worker stops in the middle of a test, or no worker runs, the page says so after less than a minute. Then send another one.
- **Delivered** means that the server took the message. A mail server can still bounce it later, and a Teams workflow can still fail.
- Each test is in the [audit log](/guide/team#audit-log).

The channels that are set with environment variables on the worker are not on the page. When one of them fails, only the worker's log says so.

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

`kind` is `slack`, `discord`, `teams` or `email`. `teams` needs a server, a reporter and a CLI that know it, so update them before you add it.

The `target` of an `email` channel is an address, several with commas between them, or a name with an address: `QA <qa@acme.com>`. When a part of it is no address, the server refuses the whole list and keeps the channels it had, and the reporter names the wrong one in the log of the run.

A `target` has at most 4,096 characters, and an `email` channel at most 50 recipients. For more people, use the address of a mailing list. The server refuses a list with a longer one in the same way. A channel that was stored before this limit and is above it gets no messages, and the page says why.

They appear on the Notifications page, where you can test them but not change them. A run that syncs the same channel again leaves it as it is, with what the page knows about its last message. A new address is a new channel. Do not commit a webhook URL to a public repository.

## Which events

| Event | Sent when |
| --- | --- |
| `flaky_detected` | A test becomes a quarantine candidate |
| `quarantine_changed` | A test is quarantined or released |
| `rca_ready` | Root-cause analysis finished for a failure signature that had none |
| `suite_regressed` | A suite's fail rate rose above its baseline |
| `suite_slowed` | A suite's average duration rose above its baseline |
| `ai_budget_spent` | The daily AI token budget is used up |

Every message names its project, so one channel can take the events of several projects.

When a run has more than ten events of one kind for a channel, such as 300 tests that turned flaky at once, the channel gets one message with the number, the first five and a link to the list. Up to ten come as separate messages. Analyses are sent when the run is processed, or after a minute when that takes longer.

The same event is sent at most once per channel in a six-hour window, and `ai_budget_spent` once a day. An event counted in a message about many is sent like any other. Delivery is best-effort: a failed send is shown on the page Notifications, written to the worker log and not retried. A [test message](#does-it-arrive) is none of these events, so it cannot be ticked or listed under `events`.
