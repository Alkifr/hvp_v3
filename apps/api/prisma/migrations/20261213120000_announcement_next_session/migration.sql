-- AlterTable
ALTER TABLE "AppAnnouncement" ADD COLUMN "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- Уже опубликованные объявления остаются с исходным моментом, чтобы текущие сессии их не потеряли.
UPDATE "AppAnnouncement" SET "publishedAt" = "createdAt";

-- CreateTable
CREATE TABLE "UserClientSession" (
    "userId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserClientSession_pkey" PRIMARY KEY ("userId","id")
);

-- AddForeignKey
ALTER TABLE "UserClientSession" ADD CONSTRAINT "UserClientSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
