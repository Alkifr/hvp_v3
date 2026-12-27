-- Повторная установка признака: ILIKE в локали C не сворачивает кириллицу, «Перрон» не совпал с «перрон».
UPDATE "Hangar"
SET "isApron" = true
WHERE "name" LIKE '%Перрон%'
   OR "name" LIKE '%перрон%'
   OR "name" LIKE '%ПЕРРОН%'
   OR "name" LIKE '%без ангара%'
   OR "name" LIKE '%Без ангара%'
   OR "name" LIKE '%БЕЗ АНГАРА%';
