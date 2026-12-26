'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const { z } = require('zod');
const { prisma: defaultPrisma } = require('./db');
const { drugs, drugsById } = require('./data/drugs');
const { analyzeInteraction } = require('./services/interaction-service');
const { ResearchServiceError, getResearchForPair } = require('./services/research-service');
const { generateBiologicalExplanation, generateEasyExplanation, normalizeLanguage, resolveAiConfig, buildProviderCandidates } = require('./services/ai-service');
const {
  THIRTY_DAYS_MS, credentialsSchema, publicUser, csrfToken, requireCsrf,
  requireAuth, establishSession, destroySession, hashPassword, argon2
} = require('./auth');

const FRONTEND_DIR = path.resolve(__dirname, '../../front end');

const querySchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50)
});
const analysisSchema = z.object({
  drugAId: z.string().trim().min(1).max(50),
  drugBId: z.string().trim().min(1).max(50),
  language: z.string().trim().max(40).optional()
}).refine(({ drugAId, drugBId }) => drugAId !== drugBId, {
  message: 'Select two different medicines.',
  path: ['drugBId']
});

const UI_LANGUAGE_CODES = [
  'en', 'ta', 'hi', 'te', 'ml', 'kn', 'bn', 'mr', 'gu', 'pa', 'ur', 'or', 'as',
  'es', 'fr', 'de', 'zh-CN', 'ja', 'ko', 'ar'
];
const uiLanguageSchema = z.object({
  language: z.enum(UI_LANGUAGE_CODES)
});

const easyExplanationSchema = z.object({
  drugAId: z.string().trim().min(1).max(50),
  drugBId: z.string().trim().min(1).max(50),
  language: z.string().trim().max(40).optional(),
  historyId: z.string().trim().max(100).nullable().optional()
}).refine(({ drugAId, drugBId }) => drugAId !== drugBId, {
  message: 'Valid drug IDs are required.',
  path: ['drugBId']
});

function allowedOrigins() {
  const defaults = 'http://localhost:3000,http://127.0.0.1:3000,http://127.0.0.1:5500,http://localhost:5500';
  const configured = (process.env.ALLOWED_ORIGINS || defaults)
    .split(',').map((origin) => origin.trim()).filter(Boolean);
  return new Set(configured);
}

function resolveSessionSecret() {
  const secret = process.env.SESSION_SECRET;
  if (secret && secret.length >= 32 && !secret.includes('replace-with-')) return secret;
  console.warn('[AI Studio] SESSION_SECRET not configured — using ephemeral random secret for this process');
  return crypto.randomBytes(32).toString('hex');
}

function createSessionStore(providedStore) {
  if (providedStore) return providedStore;
  if (process.env.DATABASE_URL) {
    try {
      const PgSession = require('connect-pg-simple')(session);
      return new PgSession({
        conString: process.env.DATABASE_URL,
        tableName: 'user_sessions',
        createTableIfMissing: false,
        pruneSessionInterval: 60 * 15
      });
    } catch {
      console.warn('[AI Studio] connect-pg-simple unavailable — using in-memory session store');
    }
  }
  return new session.MemoryStore();
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function unpackAiBundle(raw) {
  if (!raw || typeof raw !== 'object') return { easy: null, research: null };
  if ('easy' in raw || 'research' in raw) {
    return { easy: raw.easy || null, research: raw.research || null };
  }
  return { easy: null, research: raw };
}

function createApp({ prisma = defaultPrisma, sessionStore } = {}) {
  const app = express();
  const origins = allowedOrigins();
  const isProduction = process.env.NODE_ENV === 'production';
  const sessionSecret = resolveSessionSecret();
  const store = createSessionStore(sessionStore);

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  // Keep CSP disabled so CDN assets (Cytoscape, Font Awesome, Google Fonts) and inline handlers in index.html work unchanged.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: false }));
  app.use(cors({
    origin(origin, callback) {
      if (!origin || origins.has(origin) || origin.endsWith('.run.app')) return callback(null, true);
      return callback(null, false);
    },
    methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Session-Id'],
    credentials: true,
    optionsSuccessStatus: 204
  }));
  app.use(session({
    name: 'interactx.sid',
    secret: sessionSecret,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: isProduction && Boolean(process.env.FORCE_SECURE_COOKIES),
      sameSite: 'lax',
      maxAge: THIRTY_DAYS_MS
    }
  }));
  // Fallback for iframe environments where cookies may be blocked: restore session from X-Session-Id header.
  app.use((req, _res, next) => {
    const headerSid = req.get('x-session-id');
    const hasCookieSession = Boolean(req.session && (req.session.csrfToken || req.session.userId));
    if (!headerSid || hasCookieSession) return next();
    store.get(headerSid, (err, sessData) => {
      if (err || !sessData) return next();
      req.sessionID = headerSid;
      store.createSession(req, sessData);
      return next();
    });
  });
  app.use(express.json({ limit: '32kb', strict: true }));
  app.use('/api', rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));

  const authRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'AUTH_RATE_LIMITED', message: 'Too many attempts. Try again later.' } }
  });
  const researchRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RESEARCH_RATE_LIMITED', message: 'Too many research requests. Try again later.' } }
  });

  app.get('/api/health', (_req, res) => {
    const aiCfg = resolveAiConfig();
    const aiCandidates = buildProviderCandidates().map(({ provider, model }) => ({ provider, model }));
    return res.status(200).json({
      status: 'ok',
      service: 'interactx-api',
      database: prisma.isMock ? 'memory' : 'postgresql',
      ai: {
        provider: aiCfg.provider,
        model: aiCfg.model,
        configured: Boolean(aiCfg.apiKey),
        candidates: aiCandidates
      }
    });
  });

  app.get('/api/auth/csrf', (req, res) => {
    const token = csrfToken(req);
    return res.status(200).json({ csrfToken: token, sessionId: req.sessionID });
  });

  app.get('/api/stats', (_req, res) => {
    res.json({
      drugCount: drugs.length,
      targetCount: new Set(drugs.flatMap((drug) => drug.targets)).size,
      pathwayCount: new Set(drugs.flatMap((drug) => drug.pathways)).size,
      disclaimer: 'Counts are based only on the bundled demo dataset.'
    });
  });

  app.get('/api/drugs', (req, res, next) => {
    const parsed = querySchema.safeParse(req.query);
    if (!parsed.success) return next(Object.assign(new Error('Invalid query parameters.'), { status: 400, details: parsed.error.flatten() }));
    const { query, limit } = parsed.data;
    const term = query.toLocaleLowerCase();
    const results = drugs.filter((drug) => !term || `${drug.name} ${drug.class}`.toLocaleLowerCase().includes(term)).slice(0, limit);
    return res.json({ data: results, total: results.length });
  });

  app.get('/api/drugs/:id', (req, res) => {
    const drug = drugsById.get(req.params.id);
    if (!drug) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Drug not found.' } });
    return res.json({ data: drug });
  });

  app.use('/api', requireCsrf);

  app.post('/api/auth/register', authRateLimit, asyncRoute(async (req, res, next) => {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) return next(Object.assign(new Error('Invalid registration details.'), { status: 400, details: parsed.error.flatten() }));
    const { email, password } = parsed.data;
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'An account already exists for this email.' } });
    const requestedLang = typeof req.body?.preferredLanguage === 'string' && UI_LANGUAGE_CODES.includes(req.body.preferredLanguage)
      ? req.body.preferredLanguage
      : 'en';
    let user;
    try {
      const createData = { email, passwordHash: await hashPassword(password) };
      if (prisma.isMock) createData.preferredLanguage = requestedLang;
      user = await prisma.user.create({ data: createData });
    } catch (error) {
      if (error.code === 'P2002') return res.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'An account already exists for this email.' } });
      throw error;
    }
    await establishSession(req, user.id);
    return res.status(201).json({ data: { user: publicUser(user), csrfToken: req.session.csrfToken, sessionId: req.sessionID } });
  }));

  app.post('/api/auth/login', authRateLimit, asyncRoute(async (req, res, next) => {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) return next(Object.assign(new Error('Invalid login details.'), { status: 400, details: parsed.error.flatten() }));
    const { email, password } = parsed.data;
    const user = await prisma.user.findUnique({ where: { email } });
    if (!user || !(await argon2.verify(user.passwordHash, password))) {
      return res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Email or password is incorrect.' } });
    }
    await establishSession(req, user.id);
    return res.status(200).json({ data: { user: publicUser(user), csrfToken: req.session.csrfToken, sessionId: req.sessionID } });
  }));

  app.post('/api/auth/logout', asyncRoute(async (req, res) => {
    if (req.session) await destroySession(req);
    res.clearCookie('interactx.sid', { httpOnly: true, sameSite: 'lax' });
    return res.status(204).end();
  }));

  app.get('/api/auth/me', requireAuth, asyncRoute(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.session.userId } });
    if (!user) return res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' } });
    return res.json({ data: { user: publicUser(user) } });
  }));

  app.post('/api/auth/language', requireAuth, asyncRoute(async (req, res, next) => {
    const parsed = uiLanguageSchema.safeParse(req.body);
    if (!parsed.success) return next(Object.assign(new Error('Unsupported language code.'), { status: 400, details: parsed.error.flatten() }));
    const user = await prisma.user.findUnique({ where: { id: req.session.userId } });
    if (!user) return res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' } });
    let updated = user;
    if (prisma.isMock && typeof prisma.user.update === 'function') {
      updated = await prisma.user.update({
        where: { id: user.id },
        data: { preferredLanguage: parsed.data.language }
      });
    } else {
      updated = { ...user, preferredLanguage: parsed.data.language };
    }
    return res.status(200).json({ data: { user: publicUser(updated) } });
  }));

  app.post('/api/interactions/analyze', researchRateLimit, requireAuth, asyncRoute(async (req, res, next) => {
    const parsed = analysisSchema.safeParse(req.body);
    if (!parsed.success) return next(Object.assign(new Error('Invalid analysis request.'), { status: 400, details: parsed.error.flatten() }));
    const { drugAId, drugBId, language } = parsed.data;
    const drugA = drugsById.get(drugAId);
    const drugB = drugsById.get(drugBId);
    if (!drugA || !drugB) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'One or both drug IDs do not exist.' } });
    const analysis = analyzeInteraction(drugA, drugB);
    const research = await getResearchForPair(prisma, drugA, drugB, analysis);
    const targetLanguage = normalizeLanguage(language);
    const [easyExplanation, researchExplanation] = await Promise.all([
      generateEasyExplanation(prisma, analysis, research, targetLanguage),
      generateBiologicalExplanation(prisma, analysis, research)
    ]);
    const aiBundle = { easy: easyExplanation, research: researchExplanation };

    const savedHistory = await prisma.analysisHistory.create({
      data: {
        userId: req.session.userId,
        drugAId: drugA.id,
        drugBId: drugB.id,
        drugAName: drugA.name,
        drugBName: drugB.name,
        riskLevel: analysis.summary.level,
        riskLabel: analysis.summary.label,
        analysisData: analysis,
        researchData: research,
        aiExplanation: aiBundle
      }
    });

    return res.status(200).json({
      data: {
        ...analysis,
        research,
        easyExplanation,
        researchExplanation,
        aiExplanation: researchExplanation,
        historyId: savedHistory.id
      }
    });
  }));

  app.post('/api/ai/easy-explanation', researchRateLimit, requireAuth, asyncRoute(async (req, res, next) => {
    const parsed = easyExplanationSchema.safeParse(req.body);
    if (!parsed.success) return next(Object.assign(new Error('Valid drug IDs are required.'), { status: 400, details: parsed.error.flatten() }));
    const { drugAId, drugBId, language, historyId } = parsed.data;
    const drugA = drugsById.get(drugAId);
    const drugB = drugsById.get(drugBId);
    if (!drugA || !drugB) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'One or both drug IDs do not exist.' } });

    const analysis = analyzeInteraction(drugA, drugB);
    const research = await getResearchForPair(prisma, drugA, drugB, analysis);
    const easyExplanation = await generateEasyExplanation(prisma, analysis, research, normalizeLanguage(language));

    if (historyId && typeof prisma.analysisHistory?.update === 'function') {
      const existing = await prisma.analysisHistory.findFirst({ where: { id: historyId, userId: req.session.userId } });
      if (existing) {
        const bundle = unpackAiBundle(existing.aiExplanation);
        await prisma.analysisHistory.update({
          where: { id: existing.id },
          data: { aiExplanation: { easy: easyExplanation, research: bundle.research } }
        });
      }
    }

    return res.status(200).json({ data: easyExplanation });
  }));

  app.get('/api/history', requireAuth, asyncRoute(async (req, res) => {
    const limitParam = Number.parseInt(req.query.limit || '50', 10);
    const limit = Number.isInteger(limitParam) && limitParam >= 1 && limitParam <= 100 ? limitParam : 50;
    const records = await prisma.analysisHistory.findMany({
      where: { userId: req.session.userId },
      orderBy: { createdAt: 'desc' },
      take: limit
    });
    const items = records.map((record) => {
      const { research: researchAi } = unpackAiBundle(record.aiExplanation);
      return {
        id: record.id,
        drugAId: record.drugAId,
        drugBId: record.drugBId,
        drugAName: record.drugAName,
        drugBName: record.drugBName,
        riskLevel: record.riskLevel,
        riskLabel: record.riskLabel,
        createdAt: record.createdAt,
        paperCount: Array.isArray(record.researchData?.papers) ? record.researchData.papers.length : 0,
        aiStatus: researchAi?.status || 'unavailable',
        aiSummary: researchAi?.summary || null
      };
    });
    return res.json({ data: items, total: items.length });
  }));

  app.get('/api/history/:id', requireAuth, asyncRoute(async (req, res) => {
    const record = await prisma.analysisHistory.findFirst({
      where: { id: req.params.id, userId: req.session.userId }
    });
    if (!record) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Analysis history entry not found.' } });
    const { easy, research } = unpackAiBundle(record.aiExplanation);
    return res.json({
      data: {
        historyId: record.id,
        createdAt: record.createdAt,
        ...record.analysisData,
        research: record.researchData,
        easyExplanation: easy,
        researchExplanation: research,
        aiExplanation: research
      }
    });
  }));

  app.delete('/api/history/:id', requireAuth, asyncRoute(async (req, res) => {
    const deleted = await prisma.analysisHistory.deleteMany({
      where: { id: req.params.id, userId: req.session.userId }
    });
    if (!deleted.count) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Analysis history entry not found.' } });
    return res.status(204).end();
  }));

  app.use('/api', (_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }));

  // Serve the static frontend from the same Express server on port 3000.
  app.use(express.static(FRONTEND_DIR, { extensions: ['html'] }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/')) return next();
    return res.sendFile(path.join(FRONTEND_DIR, 'index.html'));
  });

  app.use((error, _req, res, _next) => {
    const status = Number.isInteger(error.status) ? error.status : error instanceof ResearchServiceError ? 502 : 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: { code: status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST', message: status === 500 ? 'An unexpected server error occurred.' : error.message, ...(error.details ? { details: error.details } : {}) } });
  });

  return app;
}

module.exports = { createApp };
