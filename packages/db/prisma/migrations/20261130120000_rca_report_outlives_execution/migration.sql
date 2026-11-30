ALTER TABLE "rca_report" ADD COLUMN "execution_started_at" TIMESTAMP(3);

UPDATE "rca_report" AS report
SET "execution_started_at" = execution."started_at"
FROM "test_execution" AS execution
WHERE execution."id" = report."execution_id";

ALTER TABLE "rca_report"
  ALTER COLUMN "execution_id" DROP NOT NULL,
  DROP CONSTRAINT "rca_report_execution_id_fkey",
  ADD CONSTRAINT "rca_report_execution_id_fkey" FOREIGN KEY ("execution_id") REFERENCES "test_execution"("id") ON DELETE SET NULL ON UPDATE CASCADE;
