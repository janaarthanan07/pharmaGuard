'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { pairKey, rankPapers, sourceTerms } = require('../src/services/research-service');

test('pair cache key is order independent', () => {
  assert.equal(pairKey({ id: 'd2' }, { id: 'd10' }), pairKey({ id: 'd10' }, { id: 'd2' }));
});

test('rankPapers places specific-pair evidence above single-drug and general-mechanism evidence', () => {
  const papers = rankPapers([
    { title: 'CYP2C19 inhibition', abstract: 'A general mechanism review.', year: 2025 },
    { title: 'Omeprazole interaction', abstract: 'Effects of omeprazole alone.', year: 2025 },
    { title: 'Omeprazole and clopidogrel', abstract: 'A study of the omeprazole clopidogrel interaction.', year: 2020 }
  ],
  { aliases: ['Omeprazole'] },
  { aliases: ['Clopidogrel'] },
  ['CYP2C19']);

  assert.deepEqual(papers.map((paper) => paper.coverage), ['specific-drug-pair', 'single-drug', 'general-mechanism']);
  assert.deepEqual(papers.map((paper) => paper.rank), [1, 2, 3]);
});

test('sourceTerms retains parenthetical generic or brand names for normalization', () => {
  assert.deepEqual(sourceTerms('Paracetamol (Acetaminophen)'), ['Paracetamol', 'Acetaminophen']);
});
