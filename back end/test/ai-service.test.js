'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  attachVerifiedCitations,
  computeInputHash,
  buildInputPayload,
  generateBiologicalExplanation
} = require('../src/services/ai-service');

test('attachVerifiedCitations maps only valid 1-based indices to verified paper metadata', () => {
  const papers = [
    {
      title: 'Clopidogrel and omeprazole CYP2C19 interaction',
      authors: ['Jane Doe', 'John Smith'],
      journal: 'Clin Pharmacol Ther',
      year: 2022,
      pmid: '123456',
      doi: '10.1000/test1',
      link: 'https://europepmc.org/article/MED/123456',
      coverage: 'specific-drug-pair'
    }
  ];

  const result = attachVerifiedCitations({
    summary: 'Summary',
    interactionType: 'Pharmacokinetic',
    biologicalMechanism: 'Mechanism [1]',
    molecularPathways: [],
    researchContext: 'Context',
    evidenceAssessment: 'Moderate',
    citedPaperIndices: [1, 1, 99, 0]
  }, papers);

  assert.equal(result.citedPapers.length, 1);
  assert.equal(result.citedPapers[0].index, 1);
  assert.equal(result.citedPapers[0].doiUrl, 'https://doi.org/10.1000/test1');
});

test('computeInputHash is deterministic for identical inputs', () => {
  const analysis = {
    drugs: [
      { id: 'd1', name: 'Drug A', class: 'Class A', targets: ['T1'], enzymes: [], pathways: ['P1'] },
      { id: 'd2', name: 'Drug B', class: 'Class B', targets: ['T1'], enzymes: [], pathways: ['P1'] }
    ],
    sharedTargets: ['T1'],
    sharedPathways: ['P1'],
    enzymeInteractions: [],
    summary: { level: 'moderate', label: 'Potential pharmacodynamic relationship' }
  };
  const research = { papers: [{ title: 'Paper 1', authors: ['A'], coverage: 'specific-drug-pair' }] };

  const hash1 = computeInputHash(buildInputPayload(analysis, research));
  const hash2 = computeInputHash(buildInputPayload(analysis, research));
  assert.equal(hash1, hash2);
});

test('generateBiologicalExplanation returns unconfigured status when API key is missing', async () => {
  const prevOpenAi = process.env.OPENAI_API_KEY;
  const prevGemini = process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;

  try {
    const result = await generateBiologicalExplanation(null, {
      drugs: [
        { id: 'd1', name: 'Drug A', class: 'Class A', targets: [], enzymes: [], pathways: [] },
        { id: 'd2', name: 'Drug B', class: 'Class B', targets: [], enzymes: [], pathways: [] }
      ],
      sharedTargets: [],
      sharedPathways: [],
      enzymeInteractions: [],
      summary: { level: 'unknown', label: 'None' }
    }, { papers: [] });

    assert.equal(result.status, 'unconfigured');
  } finally {
    if (prevOpenAi !== undefined) process.env.OPENAI_API_KEY = prevOpenAi;
    if (prevGemini !== undefined) process.env.GEMINI_API_KEY = prevGemini;
  }
});
