CREATE TYPE "OtlpTraceState" AS ENUM ('staging', 'assembled', 'expired', 'failed');

CREATE TABLE "otlp_trace" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "trace_id" TEXT NOT NULL,
    "state" "OtlpTraceState" NOT NULL DEFAULT 'staging',
    "idempotency_key" TEXT,
    "resources" JSONB NOT NULL DEFAULT '{}',
    "span_count" INTEGER NOT NULL DEFAULT 0,
    "declared_spans" INTEGER,
    "late_spans" INTEGER NOT NULL DEFAULT 0,
    "excess_spans" INTEGER NOT NULL DEFAULT 0,
    "run_span_at" TIMESTAMP(3),
    "first_span_at" TIMESTAMP(3) NOT NULL DEFAULT transaction_timestamp(),
    "last_span_at" TIMESTAMP(3) NOT NULL DEFAULT transaction_timestamp(),
    "settled_at" TIMESTAMP(3),
    "job_id" UUID,
    "last_error" TEXT,

    CONSTRAINT "otlp_trace_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "otlp_staged_span" (
    "org_id" UUID NOT NULL,
    "project_id" UUID NOT NULL,
    "trace_id" TEXT NOT NULL,
    "span_id" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "span" JSONB NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL DEFAULT transaction_timestamp(),

    CONSTRAINT "otlp_staged_span_pkey" PRIMARY KEY ("project_id","trace_id","span_id")
);

CREATE INDEX "otlp_trace_state_run_span_at_idx" ON "otlp_trace"("state", "run_span_at");

CREATE INDEX "otlp_trace_state_last_span_at_idx" ON "otlp_trace"("state", "last_span_at");

CREATE INDEX "otlp_trace_org_id_idx" ON "otlp_trace"("org_id");

CREATE UNIQUE INDEX "otlp_trace_project_id_trace_id_key" ON "otlp_trace"("project_id", "trace_id");

CREATE INDEX "otlp_staged_span_org_id_idx" ON "otlp_staged_span"("org_id");

ALTER TABLE "otlp_trace" ADD CONSTRAINT "otlp_trace_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "otlp_staged_span" ADD CONSTRAINT "otlp_staged_span_project_id_trace_id_fkey" FOREIGN KEY ("project_id", "trace_id") REFERENCES "otlp_trace"("project_id", "trace_id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "otlp_staged_span" ADD CONSTRAINT "otlp_staged_span_project_id_fkey" FOREIGN KEY ("project_id") REFERENCES "project"("id") ON DELETE CASCADE ON UPDATE CASCADE;

