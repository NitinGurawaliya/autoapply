-- Phase Q (docs/search/TDD.md 4.3): the open India jobs with every column the search's counts read, so a search
-- without words counts from the index alone instead of reading ~80,000 wide job rows. Additive only.
CREATE INDEX "Job_search_open_idx" ON "Job" ("postedAt")
  INCLUDE ("companyId", source, cities, department, "experienceMin", "salaryMin")
  WHERE "closedAt" IS NULL AND eligibility IN ('india', 'remote_india');
