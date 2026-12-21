ALTER TABLE "notification_channel" ADD COLUMN "last_delivered_at" TIMESTAMP(3),
ADD COLUMN "last_attempt_at" TIMESTAMP(3),
ADD COLUMN "last_failure" TEXT,
ADD COLUMN "test_state" TEXT,
ADD COLUMN "test_requested_at" TIMESTAMP(3);
