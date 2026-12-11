-- Phase Q (docs/search/TDD.md 4.1): the department a job sits in (lib/department.ts departmentOf, the company pages'
-- grouping), stored so the search can count jobs by field without reading titles. Written by storeJobs and
-- scripts/search-backfill.ts. Additive only.
ALTER TABLE "Job" ADD COLUMN "department" TEXT;
CREATE INDEX "Job_department_idx" ON "Job" ("department");
