'use strict';

const EUROPE_PMC_URL = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const RXNORM_URL = 'https://rxnav.nlm.nih.gov/REST';
const CROSSREF_URL = 'https://api.crossref.org/works';

class ResearchServiceError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'ResearchServiceError';
    this.cause = cause;
  }
}

function unique(values) {
  return [...new Set(values.filter(Boolean).map((value) => value.trim()).filter(Boolean))];
}

function timeoutMs() {
  const value = Number.parseInt(process.env.RESEARCH_TIMEOUT_MS || '10000', 10);
  return Number.isInteger(value) && value >= 1000 && value <= 30000 ? value : 10000;
}

function cacheTtlMs() {
  const days = Number.parseInt(process.env.RESEARCH_CACHE_TTL_DAYS || '7', 10);
  return (Number.isInteger(days) && days >= 1 && days <= 30 ? days : 7) * 24 * 60 * 60 * 1000;
}

async function getJson(url, { headers = {}, allowNotFound = false } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs());
  try {
    const response = await fetch(url, { headers: { accept: 'application/json', ...headers }, signal: controller.signal });
    if (allowNotFound && response.status === 404) return null;
    if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}.`);
    return await response.json();
  } catch (error) {
    if (error.name === 'AbortError') throw new ResearchServiceError('A research provider timed out.', error);
    throw error instanceof ResearchServiceError ? error : new ResearchServiceError('A research provider could not be reached.', error);
  } finally {
    clearTimeout(timer);
  }
}

function sourceTerms(name) {
  const parenthetical = [...name.matchAll(/\(([^)]+)\)/g)].flatMap((match) => match[1].split(/[;,/]/));
  const base = name.replace(/\s*\([^)]*\)/g, '').replace(/\s+/g, ' ').trim();
  return unique([base, ...parenthetical]).slice(0, 4);
}

function cleanSearchTerm(term) {
  return term.replace(/["\\]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100);
}

function quotedOr(terms) {
  const cleaned = unique(terms.map(cleanSearchTerm));
  return cleaned.length === 1 ? `"${cleaned[0]}"` : `(${cleaned.map((term) => `"${term}"`).join(' OR ')})`;
}

async function normalizeDrug(drug) {
  const aliases = sourceTerms(drug.name);
  const normalized = { id: drug.id, inputName: drug.name, canonicalName: aliases[0], rxcui: null, aliases };

  for (const term of aliases) {
    try {
      const approximate = await getJson(`${RXNORM_URL}/approximateTerm.json?${new URLSearchParams({ term, maxEntries: '1', option: '1' })}`);
      const candidate = approximate.approximateGroup?.candidate?.[0];
      if (!candidate?.rxcui) continue;
      const properties = await getJson(`${RXNORM_URL}/rxcui/${encodeURIComponent(candidate.rxcui)}/properties.json`);
      const canonicalName = properties.properties?.name || term;
      return { ...normalized, canonicalName, rxcui: candidate.rxcui, aliases: unique([canonicalName, ...aliases]) };
    } catch (_error) {
      // Search can still proceed with the curated demo-dataset names.
    }
  }
  return normalized;
}

function stripMarkup(value) {
  return typeof value === 'string' ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

function toAuthors(authorString) {
  return typeof authorString === 'string' ? authorString.split(/;\s*/).map((author) => author.trim()).filter(Boolean) : [];
}

function paperFromEuropePmc(record, searchType) {
  const source = record.source || 'MED';
  const sourceId = String(record.id || record.pmid || record.pmcid || '');
  const pmid = record.pmid || (source === 'MED' ? sourceId : null);
  return {
    source: 'EUROPE_PMC',
    sourceId,
    pmid: pmid ? String(pmid) : null,
    pmcid: record.pmcid || (source === 'PMC' ? sourceId : null),
    doi: record.doi ? String(record.doi).replace(/^https?:\/\/doi\.org\//i, '') : null,
    title: stripMarkup(record.title) || 'Untitled publication',
    authors: toAuthors(record.authorString),
    journal: stripMarkup(record.journalTitle) || null,
    year: /^\d{4}$/.test(String(record.pubYear || '')) ? Number(record.pubYear) : null,
    abstract: stripMarkup(record.abstractText) || null,
    link: `https://europepmc.org/article/${encodeURIComponent(source)}/${encodeURIComponent(sourceId)}`,
    searchType
  };
}

async function searchEuropePmc(query, pageSize = 15) {
  const url = `${EUROPE_PMC_URL}?${new URLSearchParams({ query, format: 'json', resultType: 'core', pageSize: String(pageSize), synonym: 'true' })}`;
  const data = await getJson(url);
  return Array.isArray(data.resultList?.result) ? data.resultList.result : [];
}

function textIncludesOne(text, terms) {
  return terms.some((term) => text.includes(term.toLowerCase()));
}

function classifyCoverage(paper, drugATerms, drugBTerms, mechanismTerms) {
  const text = `${paper.title} ${paper.abstract || ''}`.toLowerCase();
  const hasA = textIncludesOne(text, drugATerms);
  const hasB = textIncludesOne(text, drugBTerms);
  if (hasA && hasB) return 'specific-drug-pair';
  if (hasA || hasB) return 'single-drug';
  if (textIncludesOne(text, mechanismTerms)) return 'general-mechanism';
  return 'general-mechanism';
}

function rankPapers(papers, drugA, drugB, mechanismTerms) {
  const priorities = { 'specific-drug-pair': 0, 'single-drug': 1, 'general-mechanism': 2 };
  const seen = new Set();
  return papers
    .map((paper) => ({ ...paper, coverage: classifyCoverage(paper, drugA.aliases, drugB.aliases, mechanismTerms) }))
    .filter((paper) => {
      const key = paper.doi?.toLowerCase() || paper.pmid || `${paper.title.toLowerCase()}-${paper.year || ''}`;
      if (!key || seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort((left, right) => priorities[left.coverage] - priorities[right.coverage] || (right.year || 0) - (left.year || 0))
    .slice(0, 20)
    .map((paper, index) => ({ ...paper, rank: index + 1 }));
}

function crossrefHeaders() {
  const mailto = process.env.CROSSREF_MAILTO;
  return { 'user-agent': `INTERACTX/1.0${mailto ? ` (mailto:${mailto})` : ''}` };
}

async function enrichWithCrossref(paper) {
  if (!paper.doi) return paper;
  try {
    const result = await getJson(`${CROSSREF_URL}/${encodeURIComponent(paper.doi)}`, { headers: crossrefHeaders(), allowNotFound: true });
    if (!result?.message) return paper;
    const metadata = result.message;
    const authors = Array.isArray(metadata.author)
      ? metadata.author.map((author) => [author.given, author.family].filter(Boolean).join(' ')).filter(Boolean)
      : paper.authors;
    const year = metadata.published?.['date-parts']?.[0]?.[0] || metadata.issued?.['date-parts']?.[0]?.[0] || paper.year;
    return {
      ...paper,
      title: metadata.title?.[0] || paper.title,
      authors,
      journal: metadata['container-title']?.[0] || paper.journal,
      year: Number.isInteger(year) ? year : paper.year,
      doi: metadata.DOI || paper.doi,
      crossref: { checked: true, url: metadata.URL || `https://doi.org/${paper.doi}` }
    };
  } catch (_error) {
    return { ...paper, crossref: { checked: false } };
  }
}

function pairKey(drugA, drugB) {
  return [drugA.id, drugB.id].sort().join(':');
}

function toResponse(cache, cached) {
  return {
    cacheId: cache.id,
    status: cache.status,
    cached,
    fetchedAt: cache.fetchedAt,
    expiresAt: cache.expiresAt,
    normalizedDrugs: cache.normalizedDrugs,
    warnings: cache.warnings || [],
    papers: cache.papers.map((paper) => ({
      id: paper.id,
      source: paper.source,
      pmid: paper.pmid,
      pmcid: paper.pmcid,
      doi: paper.doi,
      title: paper.title,
      authors: paper.authors,
      journal: paper.journal,
      year: paper.year,
      abstract: paper.abstract,
      link: paper.link,
      coverage: paper.coverage,
      rank: paper.rank,
      crossref: paper.crossref
    }))
  };
}

async function getResearchForPair(prisma, drugA, drugB, detection) {
  const key = pairKey(drugA, drugB);
  const cached = await prisma.researchCache.findUnique({ where: { pairKey: key }, include: { papers: { orderBy: { rank: 'asc' } } } });
  if (cached && cached.status === 'ready' && cached.expiresAt > new Date()) return toResponse(cached, true);

  const warnings = [];
  try {
    const [normalizedA, normalizedB] = await Promise.all([normalizeDrug(drugA), normalizeDrug(drugB)]);
    if (!normalizedA.rxcui || !normalizedB.rxcui) warnings.push('One or more medicine names could not be confirmed with RxNorm; the dataset name was used for the search.');
    const pairQuery = `${quotedOr(normalizedA.aliases)} AND ${quotedOr(normalizedB.aliases)}`;
    const mechanismTerms = unique([
      ...detection.enzymeInteractions.map((item) => item.enzyme),
      ...detection.sharedTargets,
      ...detection.sharedPathways,
      'drug interaction'
    ]);
    const mechanismQuery = `(${quotedOr([normalizedA.canonicalName, normalizedB.canonicalName])}) AND ${quotedOr(mechanismTerms.slice(0, 6))}`;
    const [pairResults, mechanismResults] = await Promise.all([
      searchEuropePmc(pairQuery, 15),
      searchEuropePmc(mechanismQuery, 10)
    ]);
    const ranked = rankPapers([
      ...pairResults.map((record) => paperFromEuropePmc(record, 'pair-search')),
      ...mechanismResults.map((record) => paperFromEuropePmc(record, 'mechanism-search'))
    ], normalizedA, normalizedB, mechanismTerms);
    const papers = await Promise.all(ranked.map(enrichWithCrossref));
    if (!papers.length) warnings.push('No matching publications were returned by Europe PMC for this search.');

    const expiresAt = new Date(Date.now() + cacheTtlMs());
    const stored = await prisma.$transaction(async (tx) => {
      const cache = await tx.researchCache.upsert({
        where: { pairKey: key },
        create: { pairKey: key, normalizedDrugs: [normalizedA, normalizedB], status: 'ready', warnings, expiresAt },
        update: { normalizedDrugs: [normalizedA, normalizedB], status: 'ready', warnings, fetchedAt: new Date(), expiresAt }
      });
      await tx.researchPaper.deleteMany({ where: { cacheId: cache.id } });
      if (papers.length) {
        await tx.researchPaper.createMany({ data: papers.map((paper) => ({
          cacheId: cache.id, source: paper.source, sourceId: paper.sourceId, pmid: paper.pmid, pmcid: paper.pmcid,
          doi: paper.doi, title: paper.title, authors: paper.authors, journal: paper.journal, year: paper.year,
          abstract: paper.abstract, link: paper.link, coverage: paper.coverage, rank: paper.rank, crossref: paper.crossref || null
        })) });
      }
      return tx.researchCache.findUniqueOrThrow({ where: { id: cache.id }, include: { papers: { orderBy: { rank: 'asc' } } } });
    });
    return toResponse(stored, false);
  } catch (error) {
    throw error instanceof ResearchServiceError ? error : new ResearchServiceError('Research retrieval failed.', error);
  }
}

module.exports = { ResearchServiceError, getResearchForPair, rankPapers, pairKey, sourceTerms };
