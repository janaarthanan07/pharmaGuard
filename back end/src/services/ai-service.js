'use strict';

const crypto = require('node:crypto');
const { z } = require('zod');

const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

const aiOutputSchema = z.object({
  summary: z.string().trim().min(1),
  interactionType: z.string().trim().min(1),
  biologicalMechanism: z.string().trim().min(1),
  molecularPathways: z.array(z.object({
    name: z.string().trim().min(1),
    role: z.string().trim().min(1),
    mechanism: z.string().trim().min(1)
  })).default([]),
  researchContext: z.string().trim().min(1),
  evidenceAssessment: z.string().trim().min(1),
  citedPaperIndices: z.array(z.number().int().min(1)).default([])
});

function resolveAiConfig() {
  const explicitProvider = (process.env.AI_PROVIDER || '').trim().toLowerCase();
  const hasOpenAi = Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_API_KEY.trim());
  const hasGemini = Boolean(process.env.GEMINI_API_KEY && process.env.GEMINI_API_KEY.trim());

  let provider = explicitProvider;
  if (!provider) {
    if (hasGemini && !hasOpenAi) provider = 'gemini';
    else provider = 'openai';
  }
  if (provider !== 'openai' && provider !== 'gemini') {
    provider = 'openai';
  }

  const defaultModel = provider === 'gemini' ? 'gemini-3.5-flash-lite' : 'gpt-4.1-mini';
  const model = (process.env.AI_MODEL || '').trim() || defaultModel;
  const apiKey = provider === 'gemini'
    ? (process.env.GEMINI_API_KEY || '').trim()
    : (process.env.OPENAI_API_KEY || '').trim();

  const rawTimeout = Number.parseInt(process.env.AI_TIMEOUT_MS || '30000', 10);
  const timeoutMs = Number.isInteger(rawTimeout) && rawTimeout >= 3000 && rawTimeout <= 120000 ? rawTimeout : 30000;

  return { provider, model, apiKey, timeoutMs };
}

function buildInputPayload(analysis, research) {
  const papers = (research?.papers || []).slice(0, 10).map((paper, idx) => ({
    index: idx + 1,
    title: paper.title,
    authors: (paper.authors || []).slice(0, 5),
    journal: paper.journal || null,
    year: paper.year || null,
    pmid: paper.pmid || null,
    doi: paper.doi || null,
    coverage: paper.coverage,
    abstract: paper.abstract ? paper.abstract.slice(0, 1200) : null
  }));

  return {
    drugs: analysis.drugs.map((d) => ({
      id: d.id,
      name: d.name,
      class: d.class,
      targets: d.targets,
      enzymes: d.enzymes,
      pathways: d.pathways
    })),
    sharedTargets: analysis.sharedTargets,
    sharedPathways: analysis.sharedPathways,
    enzymeInteractions: analysis.enzymeInteractions,
    summary: analysis.summary,
    papers
  };
}

function computeInputHash(payload) {
  return crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

function buildPrompts(payload) {
  const systemPrompt = [
    'You are a senior pharmacology, biochemistry, and molecular biology research assistant.',
    'Your task is to generate a clear, rigorous, academic-grade biological explanation for a potential drug-drug interaction.',
    'Ground every mechanistic claim strictly in the provided molecular dataset (targets, enzymes, transporters, pathways) and the provided published research papers.',
    'Do NOT fabricate citations, DOIs, PMIDs, authors, or clinical claims. Only reference papers from the provided numbered list using their 1-based index in citedPaperIndices.',
    'If no direct overlap exists in the dataset or few pair-specific papers exist, explain the distinct biological pathways of each medicine and note the evidence gap transparently.',
    'Return ONLY a valid JSON object matching this exact schema:',
    '{',
    '  "summary": "2-3 sentence scientific overview of the interaction or lack thereof",',
    '  "interactionType": "e.g. Pharmacokinetic (CYP-mediated) / Pharmacodynamic / Combined / No Direct Dataset Overlap",',
    '  "biologicalMechanism": "Detailed multi-paragraph explanation of the molecular, enzymatic, receptor, and biochemical pathways involved, citing relevant paper indices like [1], [2] inline.",',
    '  "molecularPathways": [{ "name": "Target, enzyme, or pathway name", "role": "e.g. CYP2C19 Inhibition / COX-1 Shared Target", "mechanism": "Biochemical effect and downstream consequence" }],',
    '  "researchContext": "Academic and research synthesis summarizing what the retrieved literature demonstrates, including study context and limitations.",',
    '  "evidenceAssessment": "Objective assessment of the strength and specificity of the retrieved evidence (e.g., pair-specific studies vs. single-drug/mechanistic studies).",',
    '  "citedPaperIndices": [1, 2]',
    '}'
  ].join('\n');

  const userPrompt = `Analyze the biological interaction using the following curated dataset and retrieved literature:\n\n${JSON.stringify(payload, null, 2)}`;
  return { systemPrompt, userPrompt };
}

function extractJsonText(rawText) {
  if (typeof rawText !== 'string') throw new Error('AI provider returned an empty response.');
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fencedMatch ? fencedMatch[1].trim() : trimmed;
}

async function callOpenAi({ model, apiKey, timeoutMs, systemPrompt, userPrompt }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(OPENAI_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`OpenAI API returned HTTP ${response.status}${errorText ? `: ${errorText.slice(0, 200)}` : ''}`);
    }
    const data = await response.json();
    const content = data.choices?.[0]?.message?.content;
    return JSON.parse(extractJsonText(content));
  } finally {
    clearTimeout(timer);
  }
}

async function callGemini({ model, apiKey, timeoutMs, systemPrompt, userPrompt }) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const url = `${GEMINI_BASE_URL}/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt }] },
        contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
        generationConfig: {
          temperature: 0.2,
          responseMimeType: 'application/json'
        }
      }),
      signal: controller.signal
    });
    if (!response.ok) {
      const errorText = await response.text().catch(() => '');
      throw new Error(`Gemini API returned HTTP ${response.status}${errorText ? `: ${errorText.slice(0, 200)}` : ''}`);
    }
    const data = await response.json();
    const content = data.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('');
    return JSON.parse(extractJsonText(content));
  } finally {
    clearTimeout(timer);
  }
}

function attachVerifiedCitations(parsed, papers) {
  const maxIndex = papers.length;
  const uniqueIndices = [...new Set(parsed.citedPaperIndices.filter((i) => i >= 1 && i <= maxIndex))];
  const citedPapers = uniqueIndices.map((idx) => {
    const paper = papers[idx - 1];
    return {
      index: idx,
      title: paper.title,
      authors: paper.authors || [],
      journal: paper.journal || null,
      year: paper.year || null,
      pmid: paper.pmid || null,
      doi: paper.doi || null,
      link: paper.link,
      doiUrl: paper.doi ? `https://doi.org/${paper.doi}` : null,
      coverage: paper.coverage
    };
  });

  return {
    summary: parsed.summary,
    interactionType: parsed.interactionType,
    biologicalMechanism: parsed.biologicalMechanism,
    molecularPathways: parsed.molecularPathways,
    researchContext: parsed.researchContext,
    evidenceAssessment: parsed.evidenceAssessment,
    citedPapers
  };
}

async function generateBiologicalExplanation(prisma, analysis, research) {
  const config = resolveAiConfig();
  if (!config.apiKey) {
    return {
      status: 'unconfigured',
      provider: config.provider,
      model: config.model,
      cached: false,
      message: `AI explanations require an API key for ${config.provider.toUpperCase()} (${config.provider === 'gemini' ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY'}) in the backend .env file.`
    };
  }

  const payload = buildInputPayload(analysis, research);
  const inputHash = computeInputHash(payload);
  const researchCacheId = research?.cacheId;

  if (researchCacheId && prisma?.aiExplanationCache) {
    const cached = await prisma.aiExplanationCache.findUnique({
      where: {
        researchCacheId_provider_model_inputHash: {
          researchCacheId,
          provider: config.provider,
          model: config.model,
          inputHash
        }
      }
    });
    if (cached) {
      return {
        status: 'ready',
        provider: config.provider,
        model: config.model,
        cached: true,
        createdAt: cached.createdAt,
        ...cached.explanation
      };
    }
  }

  try {
    const { systemPrompt, userPrompt } = buildPrompts(payload);
    const rawJson = config.provider === 'gemini'
      ? await callGemini({ ...config, systemPrompt, userPrompt })
      : await callOpenAi({ ...config, systemPrompt, userPrompt });

    const validated = aiOutputSchema.parse(rawJson);
    const explanation = attachVerifiedCitations(validated, research?.papers || []);

    if (researchCacheId && prisma?.aiExplanationCache) {
      const saved = await prisma.aiExplanationCache.upsert({
        where: {
          researchCacheId_provider_model_inputHash: {
            researchCacheId,
            provider: config.provider,
            model: config.model,
            inputHash
          }
        },
        create: {
          researchCacheId,
          provider: config.provider,
          model: config.model,
          inputHash,
          explanation
        },
        update: {
          explanation
        }
      });
      return {
        status: 'ready',
        provider: config.provider,
        model: config.model,
        cached: false,
        createdAt: saved.createdAt,
        ...explanation
      };
    }

    return {
      status: 'ready',
      provider: config.provider,
      model: config.model,
      cached: false,
      createdAt: new Date().toISOString(),
      ...explanation
    };
  } catch (error) {
    const message = error.name === 'AbortError'
      ? 'The AI explanation request timed out. You can still review the biological interaction data and retrieved research papers below.'
      : `AI explanation could not be generated: ${error.message}`;
    return {
      status: 'error',
      provider: config.provider,
      model: config.model,
      cached: false,
      message
    };
  }
}

module.exports = {
  generateBiologicalExplanation,
  resolveAiConfig,
  buildInputPayload,
  computeInputHash,
  attachVerifiedCitations,
  aiOutputSchema
};
