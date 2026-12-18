# @flakemetry/notify

## 0.1.1

### Patch Changes

- 5207e32: The tracker no longer changes issues it did not file.
  
  It knew an issue by its number only. After a project got another repository, the next sweep took the issue with the same number there, put its own text into it, and closed it when the test recovered. The worker now checks that an issue is in the repository of the project, or has the hidden line that names the test. It leaves any other issue alone and files a new one for a test that is still flaky.
  
  An issue that was deleted on GitHub made every sweep fail for its test. The test gets a new issue now.

## 0.1.0

### Minor Changes

- 6f71e52: New `ai_budget_spent` notification, sent when a project's daily LLM token budget runs out and root-cause analysis pauses. Subscribe on any channel — Slack, Discord, email or a signed webhook. Deduplicated per project per day, since the budget is re-checked on every run.
