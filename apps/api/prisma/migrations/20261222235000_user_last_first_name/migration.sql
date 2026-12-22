-- Фамилия и имя хранятся отдельно; displayName остаётся собранной подписью.
ALTER TABLE "User" ADD COLUMN "lastName" TEXT;
ALTER TABLE "User" ADD COLUMN "firstName" TEXT;

UPDATE "User"
SET
  "lastName" = CASE
    WHEN "displayName" IS NULL OR btrim("displayName") = '' THEN NULL
    WHEN position(' ' IN btrim("displayName")) = 0 THEN NULL
    ELSE split_part(regexp_replace(btrim("displayName"), '\s+', ' ', 'g'), ' ', 1)
  END,
  "firstName" = CASE
    WHEN "displayName" IS NULL OR btrim("displayName") = '' THEN NULL
    WHEN position(' ' IN btrim("displayName")) = 0 THEN btrim("displayName")
    ELSE btrim(substr(
      regexp_replace(btrim("displayName"), '\s+', ' ', 'g'),
      length(split_part(regexp_replace(btrim("displayName"), '\s+', ' ', 'g'), ' ', 1)) + 2
    ))
  END;
