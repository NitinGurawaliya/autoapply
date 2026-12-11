-- Phase Q4 (docs/search/TDD.md 5): the search's role filter reads Job."roleFamily", so the covering index carries it too
-- and a search by role still counts from the index alone. Same index, one more column.
DROP INDEX IF EXISTS "Job_search_open_idx";
CREATE INDEX "Job_search_open_idx" ON "Job" ("postedAt")
  INCLUDE ("companyId", source, cities, department, "experienceMin", "salaryMin", "roleFamily")
  WHERE "closedAt" IS NULL AND eligibility IN ('india', 'remote_india');
