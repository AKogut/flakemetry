---
'@flakemetry/api': minor
---

The containers of `deploy/compose` and of the quickstart keep at most five log files of 20 MB each. Before, there was no limit, and on a Docker with default settings the log of the api grew until the disk of the host was full. `FLAKEMETRY_LOG_MAX_SIZE` and `FLAKEMETRY_LOG_MAX_FILES` in `.env` change the limits.

The next `docker compose up -d` recreates the containers, so their logs start empty. If your Docker sends logs to another driver by default, these files now go to `json-file`: set the driver under `logging` in a compose override file to keep yours.
