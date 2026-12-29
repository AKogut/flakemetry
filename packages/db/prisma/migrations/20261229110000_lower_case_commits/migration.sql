UPDATE "run" SET "commit_sha" = lower("commit_sha") WHERE "commit_sha" ~ '[A-F]';

UPDATE "ingestion_job" SET "commit_sha" = lower("commit_sha") WHERE "commit_sha" ~ '[A-F]';
