ALTER TABLE "error_signature"
  ADD COLUMN "analysis_after" TIMESTAMP(3),
  ADD COLUMN "unused_answers" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "failed_requests" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE "rca_unused_answer" (
  "id" UUID NOT NULL,
  "org_id" UUID NOT NULL,
  "project_id" UUID NOT NULL,
  "signature_id" UUID NOT NULL,
  "llm_model" TEXT NOT NULL,
  "prompt_version" TEXT NOT NULL,
  "token_cost" INTEGER NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "rca_unused_answer_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "rca_unused_answer_project_id_fkey" FOREIGN KEY ("project_id")
    REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "rca_unused_answer_signature_id_fkey" FOREIGN KEY ("signature_id")
    REFERENCES "error_signature"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "rca_unused_answer_org_id_idx" ON "rca_unused_answer"("org_id");
CREATE INDEX "rca_unused_answer_project_id_created_at_idx" ON "rca_unused_answer"("project_id", "created_at" DESC);
CREATE INDEX "rca_unused_answer_signature_id_idx" ON "rca_unused_answer"("signature_id");
