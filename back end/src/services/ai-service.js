'use strict';

const crypto = require('node:crypto');
const { GoogleGenAI } = require('@google/genai');
const { z } = require('zod');

const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';

const aiOutputSchema = z.object({
  summary: z.string().trim().min(1),
  interactionType: z.string().trim().min(1),
  biologicalMechanism: z.string().trim().min(1),
  molecularMechanism: z.string().trim().optional(),
  pharmacokineticsAdme: z.string().trim().optional(),
  pharmacodynamics: z.string().trim().optional(),
  evidenceDistinction: z.string().trim().optional(),
  molecularPathways: z.array(z.object({
    name: z.string().trim().min(1),
    role: z.string().trim().min(1),
    mechanism: z.string().trim().min(1)
  })).default([]),
  researchContext: z.string().trim().min(1),
  evidenceAssessment: z.string().trim().min(1),
  citedPaperIndices: z.array(z.number().int().min(1)).default([])
});

const RESEARCH_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    interactionType: { type: 'string' },
    biologicalMechanism: { type: 'string' },
    pharmacokineticsAdme: { type: 'string' },
    pharmacodynamics: { type: 'string' },
    molecularPathways: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          name: { type: 'string' },
          role: { type: 'string' },
          mechanism: { type: 'string' }
        },
        required: ['name', 'role', 'mechanism']
      }
    },
    evidenceDistinction: { type: 'string' },
    researchContext: { type: 'string' },
    evidenceAssessment: { type: 'string' },
    citedPaperIndices: {
      type: 'array',
      items: { type: 'integer' }
    }
  },
  required: [
    'summary',
    'interactionType',
    'biologicalMechanism',
    'molecularPathways',
    'researchContext',
    'evidenceAssessment',
    'citedPaperIndices'
  ]
};

function buildEasyResponseSchema(language) {
  const blockSchema = {
    type: 'object',
    properties: {
      whatHappens: { type: 'string' },
      whyItOccurs: { type: 'string' },
      biologicalProcesses: { type: 'string' },
      bodyEffect: { type: 'string' },
      analogy: { type: 'string' }
    },
    required: ['whatHappens', 'whyItOccurs', 'biologicalProcesses', 'bodyEffect', 'analogy']
  };
  return {
    type: 'object',
    properties: {
      english: blockSchema,
      translated: {
        type: 'object',
        properties: {
          language: { type: 'string', description: `Target language name (${language})` },
          ...blockSchema.properties
        },
        required: ['language', ...blockSchema.required]
      }
    },
    required: ['english', 'translated']
  };
}

function resolveGeminiModel(rawModel) {
  const trimmed = (rawModel || '').trim();
  if (!trimmed || !/^gemini-/i.test(trimmed)) return DEFAULT_GEMINI_MODEL;
  return trimmed;
}

function resolveAiConfig() {
  const apiKey = (process.env.GEMINI_API_KEY || process.env.gemini_api_ke || '').trim();
  const model = resolveGeminiModel(process.env.AI_MODEL);
  const rawTimeout = Number.parseInt(process.env.AI_TIMEOUT_MS || '60000', 10);
  const timeoutMs = Number.isInteger(rawTimeout) && rawTimeout >= 60000 && rawTimeout <= 120000 ? rawTimeout : 60000;

  return {
    provider: 'gemini',
    model,
    apiKey,
    timeoutMs
  };
}

function buildProviderCandidates() {
  const config = resolveAiConfig();
  return config.apiKey ? [config] : [];
}

let cachedGeminiClient = null;
let cachedGeminiKey = '';
function getGeminiClient(apiKey, timeoutMs = 60000) {
  if (cachedGeminiClient && cachedGeminiKey === apiKey) return cachedGeminiClient;
  cachedGeminiClient = new GoogleGenAI({
    apiKey,
    httpOptions: { timeout: timeoutMs, headers: { 'User-Agent': 'aistudio-build' } }
  });
  cachedGeminiKey = apiKey;
  return cachedGeminiClient;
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
    abstract: paper.abstract ? paper.abstract.slice(0, 600) : null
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
    '  "pharmacokineticsAdme": "Concise ADME, CYP enzyme, and transporter analysis grounded in the dataset and papers.",',
    '  "pharmacodynamics": "Concise receptor and downstream biological pathway interaction analysis.",',
    '  "molecularPathways": [{ "name": "Target, enzyme, or pathway name", "role": "e.g. CYP2C19 Inhibition / COX-1 Shared Target", "mechanism": "Biochemical effect and downstream consequence" }],',
    '  "evidenceDistinction": "Explicit distinction between established evidence and theoretical or uncertain mechanisms.",',
    '  "researchContext": "Academic and research synthesis summarizing what the retrieved literature demonstrates, including study context and limitations.",',
    '  "evidenceAssessment": "Objective assessment of the strength and specificity of the retrieved evidence (e.g., pair-specific studies vs. single-drug/mechanistic studies).",',
    '  "citedPaperIndices": [1, 2]',
    '}'
  ].join('\n');

  const userPrompt = `Analyze the biological interaction using the following curated dataset and retrieved literature:\n\n${JSON.stringify(payload, null, 2)}`;
  return { systemPrompt, userPrompt };
}

function extractJsonText(rawText) {
  if (typeof rawText !== 'string' || !rawText.trim()) throw new Error('Gemini API returned an empty response.');
  const trimmed = rawText.trim();
  const fencedMatch = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  return fencedMatch ? fencedMatch[1].trim() : trimmed;
}

async function callGemini({ model, apiKey, timeoutMs, systemPrompt, userPrompt, schema }) {
  const ai = getGeminiClient(apiKey, timeoutMs);
  const responseFormat = schema
    ? { type: 'text', mime_type: 'application/json', schema }
    : { type: 'text', mime_type: 'application/json' };

  const interaction = await ai.interactions.create({
    model,
    input: userPrompt,
    system_instruction: systemPrompt,
    generation_config: { thinking_level: 'minimal' },
    response_format: responseFormat,
    store: false
  }, { timeout: timeoutMs, retries: { strategy: 'none' } });
  return JSON.parse(extractJsonText(interaction.output_text));
}

function formatGeminiError(error, prefix) {
  if (error?.name === 'AbortError') {
    return 'The Google Gemini request timed out. You can still review the biological interaction data and retrieved research papers below.';
  }
  const msg = String(error?.message || 'Unknown error');
  if (msg.includes('PERMISSION_DENIED') || msg.includes('API_KEY_INVALID') || error?.status === 403) {
    return `${prefix}: Please check your GEMINI_API_KEY in Settings > Secrets.`;
  }
  if (error?.status === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
    return `${prefix}: Google Gemini quota exceeded (HTTP 429). Please check your API key tier in Settings > Secrets.`;
  }
  return `${prefix}: ${msg}`;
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
    molecularMechanism: parsed.molecularMechanism || parsed.biologicalMechanism,
    pharmacokineticsAdme: parsed.pharmacokineticsAdme || '',
    pharmacodynamics: parsed.pharmacodynamics || '',
    evidenceDistinction: parsed.evidenceDistinction || '',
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
      message: 'Google Gemini explanations require GEMINI_API_KEY configured in Settings > Secrets.'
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
    const rawJson = await callGemini({
      ...config,
      systemPrompt,
      userPrompt,
      schema: RESEARCH_RESPONSE_SCHEMA
    });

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
    return {
      status: 'error',
      provider: config.provider,
      model: config.model,
      cached: false,
      message: formatGeminiError(error, 'AI explanation could not be generated')
    };
  }
}

const SUPPORTED_LANGUAGES = new Set([
  'Tamil', 'Hindi', 'Spanish', 'French', 'German', 'Arabic',
  'Telugu', 'Malayalam', 'Kannada', 'Bengali', 'Mandarin Chinese',
  'Portuguese', 'Japanese'
]);

function normalizeLanguage(language) {
  const value = typeof language === 'string' ? language.trim() : '';
  return SUPPORTED_LANGUAGES.has(value) ? value : 'Tamil';
}

async function generateEasyExplanation(prisma, analysis, research, targetLanguage = 'Tamil') {
  const config = resolveAiConfig();
  const language = normalizeLanguage(targetLanguage);
  if (!config.apiKey) {
    return {
      status: 'unconfigured',
      mode: 'easy',
      language,
      provider: config.provider,
      model: config.model,
      cached: false,
      message: 'Easy biological explanations require GEMINI_API_KEY configured in Settings > Secrets.'
    };
  }

  const payload = buildInputPayload(analysis, research);
  const inputHash = computeInputHash({ mode: 'easy', language, ...payload });
  const researchCacheId = research?.cacheId;
  const cacheProvider = `${config.provider}:easy:${language}`;

  if (researchCacheId && prisma?.aiExplanationCache) {
    const cached = await prisma.aiExplanationCache.findUnique({
      where: {
        researchCacheId_provider_model_inputHash: {
          researchCacheId,
          provider: cacheProvider,
          model: config.model,
          inputHash
        }
      }
    });
    if (cached) {
      return {
        status: 'ready',
        mode: 'easy',
        language,
        provider: config.provider,
        model: config.model,
        cached: true,
        createdAt: cached.createdAt,
        ...cached.explanation
      };
    }
  }

  const systemPrompt = [
    'You are a friendly science communicator explaining pharmacology to a beginner with no medical background.',
    `Generate a clear, accurate, beginner-friendly explanation in BOTH English AND ${language}.`,
    'Explain: (1) what happens when the two drugs are taken together, (2) why this happens, (3) which biological processes are involved, (4) how it affects the human body, and (5) a simple everyday analogy.',
    'Maintain scientific accuracy—do NOT invent mechanisms not supported by the dataset or papers.',
    'If no direct overlap exists in the dataset, clearly explain that each medicine works on separate pathways.',
    'Return ONLY valid JSON with this exact structure:',
    '{',
    '  "english": { "whatHappens": "...", "whyItOccurs": "...", "biologicalProcesses": "...", "bodyEffect": "...", "analogy": "..." },',
    `  "translated": { "language": "${language}", "whatHappens": "...", "whyItOccurs": "...", "biologicalProcesses": "...", "bodyEffect": "...", "analogy": "..." }`,
    '}'
  ].join('\n');
  const userPrompt = `Explain this drug combination in simple English and ${language}:\n\n${JSON.stringify(payload, null, 2)}`;

  try {
    const rawJson = await callGemini({
      ...config,
      systemPrompt,
      userPrompt,
      schema: buildEasyResponseSchema(language)
    });
    const eng = rawJson?.english || {};
    const trans = rawJson?.translated || {};
    const explanation = {
      english: {
        whatHappens: String(eng.whatHappens || ''),
        whyItOccurs: String(eng.whyItOccurs || ''),
        biologicalProcesses: String(eng.biologicalProcesses || ''),
        bodyEffect: String(eng.bodyEffect || ''),
        analogy: String(eng.analogy || '')
      },
      translated: {
        language,
        whatHappens: String(trans.whatHappens || ''),
        whyItOccurs: String(trans.whyItOccurs || ''),
        biologicalProcesses: String(trans.biologicalProcesses || ''),
        bodyEffect: String(trans.bodyEffect || ''),
        analogy: String(trans.analogy || '')
      }
    };
    if (researchCacheId && prisma?.aiExplanationCache) {
      await prisma.aiExplanationCache.upsert({
        where: {
          researchCacheId_provider_model_inputHash: {
            researchCacheId,
            provider: cacheProvider,
            model: config.model,
            inputHash
          }
        },
        create: { researchCacheId, provider: cacheProvider, model: config.model, inputHash, explanation },
        update: { explanation }
      });
    }
    return {
      status: 'ready',
      mode: 'easy',
      language,
      provider: config.provider,
      model: config.model,
      cached: false,
      createdAt: new Date().toISOString(),
      ...explanation
    };
  } catch (error) {
    return {
      status: 'error',
      mode: 'easy',
      language,
      provider: config.provider,
      model: config.model,
      cached: false,
      message: formatGeminiError(error, 'Easy explanation could not be generated')
    };
  }
}

module.exports = {
  generateBiologicalExplanation,
  generateEasyExplanation,
  normalizeLanguage,
  resolveAiConfig,
  buildProviderCandidates,
  buildInputPayload,
  computeInputHash,
  attachVerifiedCitations,
  aiOutputSchema
};
