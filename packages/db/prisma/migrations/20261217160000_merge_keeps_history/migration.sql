ALTER TABLE "identity_merge" ADD COLUMN "undo_record" JSONB;

ALTER TABLE "tracker_issue"
  ALTER COLUMN "test_identity_id" DROP NOT NULL,
  ADD COLUMN "superseded_by_id" UUID;
