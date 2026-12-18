ALTER TABLE "ingestion_job" ADD COLUMN "commit_sha" TEXT,
ADD COLUMN "ci_run_id" TEXT,
ADD COLUMN "shard_index" INTEGER,
ADD COLUMN "shard_total" INTEGER,
ADD COLUMN "variant" TEXT;

CREATE INDEX "ingestion_job_project_id_commit_sha_status_idx" ON "ingestion_job"("project_id", "commit_sha", "status");
