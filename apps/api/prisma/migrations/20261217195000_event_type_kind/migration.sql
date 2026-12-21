-- Признак типа: обычное событие или занятость без борта и типа ВС.
CREATE TYPE "EventTypeKind" AS ENUM ('EVENT', 'OCCUPANCY');

ALTER TABLE "EventType" ADD COLUMN "kind" "EventTypeKind" NOT NULL DEFAULT 'EVENT';

UPDATE "EventType" SET "kind" = 'OCCUPANCY' WHERE "code" = 'OCCUPANCY';

INSERT INTO "EventType" ("id", "code", "name", "color", "isActive", "kind", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, 'OCCUPANCY', 'Занятость', '#57534e', true, 'OCCUPANCY', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
WHERE NOT EXISTS (SELECT 1 FROM "EventType" WHERE "code" = 'OCCUPANCY');
