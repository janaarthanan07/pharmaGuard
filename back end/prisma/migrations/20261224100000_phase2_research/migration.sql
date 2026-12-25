CREATE TABLE "research_cache" (
    "id" TEXT NOT NULL,
    "pairKey" TEXT NOT NULL,
    "normalizedDrugs" JSONB NOT NULL,
    "status" TEXT NOT NULL,
    "warnings" JSONB,
    "fetchedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "research_cache_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "research_cache_pairKey_key" ON "research_cache"("pairKey");
CREATE INDEX "research_cache_expiresAt_idx" ON "research_cache"("expiresAt");

CREATE TABLE "research_papers" (
    "id" TEXT NOT NULL,
    "cacheId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "pmid" TEXT,
    "pmcid" TEXT,
    "doi" TEXT,
    "title" TEXT NOT NULL,
    "authors" JSONB NOT NULL,
    "journal" TEXT,
    "year" INTEGER,
    "abstract" TEXT,
    "link" TEXT NOT NULL,
    "coverage" TEXT NOT NULL,
    "rank" INTEGER NOT NULL,
    "crossref" JSONB,
    CONSTRAINT "research_papers_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "research_papers_cacheId_source_sourceId_key" ON "research_papers"("cacheId", "source", "sourceId");
CREATE INDEX "research_papers_cacheId_rank_idx" ON "research_papers"("cacheId", "rank");
CREATE INDEX "research_papers_pmid_idx" ON "research_papers"("pmid");

ALTER TABLE "research_papers" ADD CONSTRAINT "research_papers_cacheId_fkey"
FOREIGN KEY ("cacheId") REFERENCES "research_cache"("id") ON DELETE CASCADE ON UPDATE CASCADE;
