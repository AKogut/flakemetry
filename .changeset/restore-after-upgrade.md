---
'@flakemetry/api': patch
---

A backup taken before an upgrade restores after it. Before, `deploy/backup/restore.sh` failed when the new release had added a table that refers to an older one, and it left the api, the worker and the dashboard stopped. Now it loads the dump into a new database, runs the migrations of the installed version there, and only then puts it in place of the current one. When a step fails, the database stays as it was and the services start again. The disk of Postgres needs room for both databases while it runs.

`deploy/backup/backup.sh` keeps a dump only when it is complete and `pg_restore` can read it to its end. Before, the file of a failed backup stayed and pushed a good dump out of the rotation. `FLAKEMETRY_BACKUP_KEEP` must be 1 or more now, because 0 deleted the new dump too. Files that failed backups left behind still count as dumps: the runbook has a command that finds them.

The cron line in the runbook now names the `deploy/compose` stack. If you copied the old line on such a host, it looked for the quickstart stack and made no backup, so compare yours with the new one.
