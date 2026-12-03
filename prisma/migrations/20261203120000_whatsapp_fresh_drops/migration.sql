-- Y9 (docs/whatsapp/TDD.md 4.15): drops are new jobs the moment they come in; up to 6 a day by default (was 2 random times).
ALTER TABLE "WhatsAppLink" ALTER COLUMN "dropsPerDay" SET DEFAULT 6;
-- Links still on the old default move to the new one; a user who chose 0 or 1 keeps their choice.
UPDATE "WhatsAppLink" SET "dropsPerDay" = 6 WHERE "dropsPerDay" = 2;
