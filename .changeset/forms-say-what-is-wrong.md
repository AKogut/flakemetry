---
'@flakemetry/web': patch
---

A form in the dashboard says what is wrong and keeps what you typed. Before, a webhook address without https, a wrong confirmation, a team name that is taken or a policy value out of range replaced the page with "This page couldn't load", without a reason.

- Errors that nobody can fix in a form show a page of the dashboard with a reference for the log, a button to try again and a link back to the projects.
- The sign-in page says why a sign-in was refused. Before, a person whose email was already used with GitHub came back from single sign-on to a sign-in page without a word.
- Viewers and members no longer see the forms to create and revoke ingest tokens, and viewers no longer see the feedback form of an analysis. The server refused both already. The Members page no longer offers to remove or demote the last owner, or lets an admin try to remove an owner.
- A role or an access level that was just saved is the one the page shows. Before, the list jumped back to the old one until the next reload.
- A policy value that is not a number is refused. Before, it cleared the stored value.
