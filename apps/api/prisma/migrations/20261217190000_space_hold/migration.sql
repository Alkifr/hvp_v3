-- Занятие ангара или места без привязки к борту и типу ВС.
CREATE TABLE "SpaceHold" (
    "id" TEXT NOT NULL,
    "sandboxId" TEXT,
    "hangarId" TEXT NOT NULL,
    "layoutId" TEXT,
    "standId" TEXT,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "title" TEXT NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SpaceHold_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SpaceHold_sandboxId_hangarId_startAt_endAt_idx" ON "SpaceHold"("sandboxId", "hangarId", "startAt", "endAt");
CREATE INDEX "SpaceHold_standId_startAt_endAt_idx" ON "SpaceHold"("standId", "startAt", "endAt");
CREATE INDEX "SpaceHold_hangarId_idx" ON "SpaceHold"("hangarId");

ALTER TABLE "SpaceHold" ADD CONSTRAINT "SpaceHold_sandboxId_fkey" FOREIGN KEY ("sandboxId") REFERENCES "Sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SpaceHold" ADD CONSTRAINT "SpaceHold_hangarId_fkey" FOREIGN KEY ("hangarId") REFERENCES "Hangar"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SpaceHold" ADD CONSTRAINT "SpaceHold_layoutId_fkey" FOREIGN KEY ("layoutId") REFERENCES "HangarLayout"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "SpaceHold" ADD CONSTRAINT "SpaceHold_standId_fkey" FOREIGN KEY ("standId") REFERENCES "HangarStand"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
