-- Занятость на Гантте должна бросаться в глаза: старый серый цвет типа меняем на ярко-красный.
UPDATE "EventType"
SET "color" = '#ef4444', "updatedAt" = CURRENT_TIMESTAMP
WHERE "kind" = 'OCCUPANCY'
  AND ("color" IS NULL OR lower("color") IN ('#57534e', '#44403c', '#78716c'));
