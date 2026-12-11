-- Phase Q (docs/search/TDD.md 4.1): full-text search over every job, its city keys, and company names by trigram.
-- Additive only. The rows are filled by scripts/search-backfill.ts in batches, not here.

-- What a search matches: the title (A), the skills the posting names (B), the company's name (C) and the start of the
-- description (D), in the 'simple' configuration: role words as written, no English stemming ("react" is not
-- "reaction"). A trigger keeps it current, like "terms" (migration job_terms).
ALTER TABLE "Job" ADD COLUMN "search" tsvector;

CREATE FUNCTION job_search_vector(title TEXT, skills TEXT[], company TEXT, description TEXT) RETURNS tsvector AS $$
  SELECT setweight(to_tsvector('simple', coalesce(title, '')), 'A')
      || setweight(to_tsvector('simple', coalesce(array_to_string(skills, ' '), '')), 'B')
      || setweight(to_tsvector('simple', coalesce(company, '')), 'C')
      || setweight(to_tsvector('simple', left(coalesce(description, ''), 2000)), 'D')
$$ LANGUAGE sql IMMUTABLE;

CREATE FUNCTION job_search() RETURNS trigger AS $$
BEGIN
  NEW."search" := job_search_vector(NEW."title", NEW."skills", (SELECT name FROM "Company" WHERE id = NEW."companyId"), NEW."description");
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER job_search BEFORE INSERT OR UPDATE OF "title", "skills", "description", "companyId" ON "Job"
  FOR EACH ROW EXECUTE FUNCTION job_search();

CREATE INDEX "Job_search_idx" ON "Job" USING GIN ("search");

-- The city keys a job is in (modules/jobs/cities.ts cityKeys), written by storeJobs.
ALTER TABLE "Job" ADD COLUMN "cities" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
CREATE INDEX "Job_cities_idx" ON "Job" USING GIN ("cities");

-- The company box: a misspelt name still finds the company ("infosis" → Infosys).
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "Employer_name_trgm_idx" ON "Employer" USING GIN (lower("name") gin_trgm_ops);
