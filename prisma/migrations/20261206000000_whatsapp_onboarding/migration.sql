-- Y10 (docs/whatsapp-onboarding/TDD.md 4.3): a user made from a phone number. Additive; existing rows read as before
-- (every user so far signed in with Google, every link was made with a Join code).
ALTER TABLE "User" ADD COLUMN "createdVia" TEXT NOT NULL DEFAULT 'google';
ALTER TABLE "WhatsAppLink" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'join';
ALTER TABLE "WhatsAppLink" ADD COLUMN "consentAt" TIMESTAMP(3);

-- Y11: one-time codes sent on WhatsApp and chat sign-in tokens, stored as hashes only.
CREATE TABLE "PhoneCode" (
    "id" TEXT NOT NULL,
    "phoneKey" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "userId" TEXT,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PhoneCode_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "PhoneCode_phoneKey_createdAt_idx" ON "PhoneCode"("phoneKey", "createdAt");
