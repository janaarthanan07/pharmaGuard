CREATE TABLE "ai_explanation_cache" (
    "id" TEXT NOT NULL,
    "researchCacheId" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "inputHash" TEXT NOT NULL,
    "explanation" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ai_explanation_cache_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ai_explanation_cache_researchCacheId_provider_model_inputHash_key"
ON "ai_explanation_cache"("researchCacheId", "provider", "model", "inputHash");
CREATE INDEX "ai_explanation_cache_researchCacheId_idx" ON "ai_explanation_cache"("researchCacheId");

ALTER TABLE "ai_explanation_cache" ADD CONSTRAINT "ai_explanation_cache_researchCacheId_fkey"
FOREIGN KEY ("researchCacheId") REFERENCES "research_cache"("id") ON DELETE CASCADE ON UPDATE CASCADE;
