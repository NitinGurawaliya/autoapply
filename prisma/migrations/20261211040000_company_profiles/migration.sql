-- Phase C (docs/companies/TDD.md 4.1): what we know about each employer, from Wikidata and its own website (C3), and
-- its open jobs on the signed-in sources, so the directory can count Naukri-only companies (C4).
CREATE TABLE "EmployerProfile" (
    "employerId" TEXT NOT NULL,
    "about" TEXT,
    "industry" TEXT,
    "hq" TEXT,
    "founded" INTEGER,
    "size" TEXT,
    "listed" TEXT,
    "website" TEXT,
    "wikidataId" TEXT,
    "sources" JSONB NOT NULL DEFAULT '{}',
    "checkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EmployerProfile_pkey" PRIMARY KEY ("employerId")
);

ALTER TABLE "EmployerProfile" ADD CONSTRAINT "EmployerProfile_employerId_fkey" FOREIGN KEY ("employerId") REFERENCES "Employer"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Employer" ADD COLUMN "privateJobs" INTEGER NOT NULL DEFAULT 0;
