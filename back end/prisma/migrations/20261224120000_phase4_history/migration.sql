CREATE TABLE "analysis_history" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "drugAId" TEXT NOT NULL,
    "drugBId" TEXT NOT NULL,
    "drugAName" TEXT NOT NULL,
    "drugBName" TEXT NOT NULL,
    "riskLevel" TEXT NOT NULL,
    "riskLabel" TEXT NOT NULL,
    "analysisData" JSONB NOT NULL,
    "researchData" JSONB NOT NULL,
    "aiExplanation" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "analysis_history_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "analysis_history_userId_createdAt_idx" ON "analysis_history"("userId", "createdAt");

ALTER TABLE "analysis_history" ADD CONSTRAINT "analysis_history_userId_fkey"
FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
