-- K27: a company bucket is one company, one Naukri department and one experience band (docs/naukri/TDD.md 13.17).
ALTER TABLE "ReaderBucket" ADD COLUMN "department" INTEGER;
