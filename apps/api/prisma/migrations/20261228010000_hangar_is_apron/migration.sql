-- Перрон: стоянка вне ангара. На диаграмме «Борт / событие» красится как участок без ангара.
ALTER TABLE "Hangar" ADD COLUMN "isApron" BOOLEAN NOT NULL DEFAULT false;

UPDATE "Hangar"
SET "isApron" = true
WHERE "name" ILIKE '%перрон%'
   OR "name" ILIKE '%без ангара%';
