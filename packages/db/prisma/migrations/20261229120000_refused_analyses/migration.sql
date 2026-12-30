ALTER TABLE "error_signature"
  ADD COLUMN "refused_requests" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "refused_by" TEXT,
  ADD COLUMN "oversized_request" INTEGER;
