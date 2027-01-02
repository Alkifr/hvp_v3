-- Ангар события берётся из последней постановки в ангар, а не из первого этапа вне ангара.
WITH ranked AS (
  SELECT
    p."eventId",
    p."hangarId",
    p."layoutId",
    ROW_NUMBER() OVER (
      PARTITION BY p."eventId"
      ORDER BY p."sortOrder" DESC, p."startAt" DESC, p."id" DESC
    ) AS rn
  FROM "EventPlacement" p
  INNER JOIN "Hangar" h ON h."id" = p."hangarId"
  WHERE p."origin" = 'MANUAL'
    AND h."isApron" = false
)
UPDATE "MaintenanceEvent" AS e
SET
  "hangarId" = r."hangarId",
  "layoutId" = r."layoutId"
FROM ranked AS r
WHERE e."id" = r."eventId"
  AND r.rn = 1
  AND (
    e."hangarId" IS DISTINCT FROM r."hangarId"
    OR e."layoutId" IS DISTINCT FROM r."layoutId"
  );
