UPDATE "identity_merge" AS stranded
SET "target_identity_id" = restored."id"
FROM "identity_merge" AS undone
CROSS JOIN LATERAL (
  SELECT test."id" FROM "test_identity" AS test
  WHERE test."project_id" = undone."project_id" AND test."fingerprint" = undone."source_fingerprint"
  UNION ALL
  SELECT merged_again."source_identity_id" FROM "identity_merge" AS merged_again
  WHERE merged_again."project_id" = undone."project_id"
    AND merged_again."source_fingerprint" = undone."source_fingerprint"
    AND merged_again."undone_at" IS NULL
  LIMIT 1
) AS restored
WHERE undone."undone_at" IS NOT NULL
  AND undone."project_id" = stranded."project_id"
  AND undone."source_identity_id" = stranded."target_identity_id"
  AND stranded."undone_at" IS NULL;
