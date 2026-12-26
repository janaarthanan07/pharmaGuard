'use strict';

const crypto = require('node:crypto');

function createInMemoryPrisma() {
  const users = new Map();
  const usersByEmail = new Map();
  const history = new Map();
  const researchCaches = new Map();
  const researchCachesById = new Map();
  const researchPapers = new Map();
  const aiExplanations = new Map();

  const genId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;
  const clone = (val) => (val === undefined ? undefined : JSON.parse(JSON.stringify(val)));
  const getPapersForCache = (cacheId) =>
    [...researchPapers.values()]
      .filter((p) => p.cacheId === cacheId)
      .sort((a, b) => (a.rank || 0) - (b.rank || 0))
      .map(clone);
  const attachPapers = (cache, include) => {
    if (!cache) return null;
    const copy = clone(cache);
    copy.fetchedAt = cache.fetchedAt;
    copy.expiresAt = cache.expiresAt;
    if (include?.papers) copy.papers = getPapersForCache(cache.id);
    return copy;
  };
  const aiCacheKey = ({ researchCacheId, provider, model, inputHash }) =>
    `${researchCacheId}|${provider}|${model}|${inputHash}`;

  const client = {
    isMock: true,
    user: {
      async findUnique({ where }) {
        const record = where?.email ? usersByEmail.get(where.email) : where?.id ? users.get(where.id) : null;
        return record ? { ...record } : null;
      },
      async create({ data }) {
        if (usersByEmail.has(data.email)) {
          const err = new Error('Unique constraint failed on the fields: (`email`)');
          err.code = 'P2002';
          throw err;
        }
        const now = new Date();
        const user = {
          id: genId('usr'),
          email: data.email,
          passwordHash: data.passwordHash,
          preferredLanguage: data.preferredLanguage || 'en',
          createdAt: now,
          updatedAt: now
        };
        users.set(user.id, user);
        usersByEmail.set(user.email, user);
        return { ...user };
      },
      async update({ where, data }) {
        const record = where?.id ? users.get(where.id) : where?.email ? usersByEmail.get(where.email) : null;
        if (!record) throw new Error('User not found.');
        const updated = { ...record, ...data, updatedAt: new Date() };
        users.set(updated.id, updated);
        usersByEmail.set(updated.email, updated);
        return { ...updated };
      }
    },
    analysisHistory: {
      async create({ data }) {
        const record = {
          id: genId('hist'),
          userId: data.userId,
          drugAId: data.drugAId,
          drugBId: data.drugBId,
          drugAName: data.drugAName,
          drugBName: data.drugBName,
          riskLevel: data.riskLevel,
          riskLabel: data.riskLabel,
          analysisData: clone(data.analysisData),
          researchData: clone(data.researchData),
          aiExplanation: clone(data.aiExplanation),
          createdAt: new Date()
        };
        history.set(record.id, record);
        return { ...record };
      },
      async findMany({ where, orderBy, take = 50 } = {}) {
        let items = [...history.values()];
        if (where?.userId) items = items.filter((r) => r.userId === where.userId);
        if (orderBy?.createdAt === 'desc') items.sort((a, b) => b.createdAt - a.createdAt);
        else if (orderBy?.createdAt === 'asc') items.sort((a, b) => a.createdAt - b.createdAt);
        return items.slice(0, take).map((r) => ({ ...r }));
      },
      async findFirst({ where }) {
        for (const r of history.values()) {
          if (where?.id && r.id !== where.id) continue;
          if (where?.userId && r.userId !== where.userId) continue;
          return { ...r };
        }
        return null;
      },
      async update({ where, data }) {
        const existing = history.get(where?.id);
        if (!existing) throw new Error('Record not found.');
        const updated = { ...existing, ...clone(data), createdAt: existing.createdAt };
        history.set(existing.id, updated);
        return { ...updated };
      },
      async deleteMany({ where }) {
        let count = 0;
        for (const [id, r] of history.entries()) {
          if (where?.id && r.id !== where.id) continue;
          if (where?.userId && r.userId !== where.userId) continue;
          history.delete(id);
          count += 1;
        }
        return { count };
      }
    },
    researchCache: {
      async findUnique({ where, include }) {
        const found = where?.pairKey
          ? researchCaches.get(where.pairKey)
          : where?.id
            ? researchCachesById.get(where.id)
            : null;
        return attachPapers(found, include);
      },
      async findUniqueOrThrow({ where, include }) {
        const found = await client.researchCache.findUnique({ where, include });
        if (!found) throw new Error('ResearchCache not found.');
        return found;
      },
      async upsert({ where, create, update }) {
        const existing = where?.pairKey ? researchCaches.get(where.pairKey) : null;
        if (existing) {
          const next = {
            ...existing,
            ...clone(update),
            fetchedAt: update.fetchedAt || new Date(),
            expiresAt: update.expiresAt || existing.expiresAt
          };
          researchCaches.set(existing.pairKey, next);
          researchCachesById.set(existing.id, next);
          return { ...next };
        }
        const record = {
          id: genId('rc'),
          pairKey: create.pairKey,
          normalizedDrugs: clone(create.normalizedDrugs),
          status: create.status,
          warnings: clone(create.warnings || []),
          fetchedAt: new Date(),
          expiresAt: create.expiresAt
        };
        researchCaches.set(record.pairKey, record);
        researchCachesById.set(record.id, record);
        return { ...record };
      }
    },
    researchPaper: {
      async deleteMany({ where }) {
        let count = 0;
        for (const [id, paper] of researchPapers.entries()) {
          if (where?.cacheId && paper.cacheId !== where.cacheId) continue;
          researchPapers.delete(id);
          count += 1;
        }
        return { count };
      },
      async createMany({ data = [] }) {
        for (const item of data) {
          const id = genId('rp');
          researchPapers.set(id, { id, ...clone(item) });
        }
        return { count: data.length };
      }
    },
    aiExplanationCache: {
      async findUnique({ where }) {
        const keyObj = where?.researchCacheId_provider_model_inputHash;
        if (!keyObj) return null;
        const entry = aiExplanations.get(aiCacheKey(keyObj));
        return entry ? { ...entry, explanation: clone(entry.explanation) } : null;
      },
      async upsert({ where, create, update }) {
        const keyObj = where?.researchCacheId_provider_model_inputHash;
        const key = aiCacheKey(keyObj);
        const existing = aiExplanations.get(key);
        if (existing) {
          const next = { ...existing, explanation: clone(update.explanation) };
          aiExplanations.set(key, next);
          return { ...next, explanation: clone(next.explanation) };
        }
        const record = {
          id: genId('ai'),
          researchCacheId: create.researchCacheId,
          provider: create.provider,
          model: create.model,
          inputHash: create.inputHash,
          explanation: clone(create.explanation),
          createdAt: new Date()
        };
        aiExplanations.set(key, record);
        return { ...record, explanation: clone(record.explanation) };
      }
    },
    async $transaction(fn) {
      return fn(client);
    },
    async $disconnect() {}
  };

  return client;
}

let prisma;
const useRealPrisma = Boolean(process.env.DATABASE_URL);
if (useRealPrisma) {
  try {
    const { PrismaClient } = require('@prisma/client');
    prisma = new PrismaClient();
  } catch {
    console.warn('[AI Studio] Prisma client unavailable — using in-memory store');
    prisma = createInMemoryPrisma();
  }
} else {
  console.warn('[AI Studio] DATABASE_URL not configured — using in-memory store');
  prisma = createInMemoryPrisma();
}

module.exports = { prisma, createInMemoryPrisma };
