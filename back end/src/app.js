'use strict';

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { z } = require('zod');
const { prisma: defaultPrisma } = require('./db');
const { drugs, drugsById } = require('./data/drugs');
const { analyzeInteraction } = require('./services/interaction-service');
const { ResearchServiceError, getResearchForPair } = require('./services/research-service');
const { generateBiologicalExplanation } = require('./services/ai-service');
const {
  THIRTY_DAYS_MS, credentialsSchema, publicUser, csrfToken, requireCsrf,
  requireAuth, establishSession, destroySession, hashPassword, argon2
} = require('./auth');

const querySchema = z.object({
  query: z.string().trim().max(100).optional().default(''),
  limit: z.coerce.number().int().min(1).max(100).optional().default(50)
});
const analysisSchema = z.object({
  drugAId: z.string().trim().min(1).max(50),
  drugBId: z.string().trim().min(1).max(50)
}).refine(({ drugAId, drugBId }) => drugAId !== drugBId, {
  message: 'Select two different medicines.',
  path: ['drugBId']
});

function allowedOrigins() {
  const configured = (process.env.ALLOWED_ORIGINS || 'http://127.0.0.1:5500,http://localhost:5500')
    .split(',').map((origin) => origin.trim()).filter(Boolean);
  return new Set(configured);
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function createApp({ prisma = defaultPrisma, sessionStore } = {}) {
  const app = express();
  const origins = allowedOrigins();
  const isProduction = process.env.NODE_ENV === 'production';
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL must be configured.');
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32 || process.env.SESSION_SECRET.includes('replace-with-')) {
    throw new Error('SESSION_SECRET must be set to a random value of at least 32 characters.');
  }
  if (origins.has('*')) throw new Error('ALLOWED_ORIGINS must list explicit origins when cookie authentication is enabled.');
  const store = sessionStore || new PgSession({
    conString: process.env.DATABASE_URL,
    tableName: 'user_sessions',
    createTableIfMissing: false,
    pruneSessionInterval: 60 * 15
  });

  app.disable('x-powered-by');
  if (isProduction) app.set('trust proxy', 1);
  app.use(helmet({ crossOriginResourcePolicy: false }));
  app.use(cors({
    origin(origin, callback) {
      if (!origin || origins.has('*') || origins.has(origin)) return callback(null, true);
      return callback(new Error('This origin is not allowed by CORS.'));
    },
    methods: ['GET', 'POST', 'DELETE'],
    credentials: true,
    optionsSuccessStatus: 204
  }));
  app.use(session({
    name: 'interactx.sid',
    secret: process.env.SESSION_SECRET,
    store,
    resave: false,
    saveUninitialized: false,
    rolling: true,
    cookie: {
      httpOnly: true,
      secure: isProduction,
      sameSite: 'lax',
      maxAge: THIRTY_DAYS_MS
    }
  }));
  app.use(express.json({ limit: '32kb', strict: true }));
  app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 300, standardHeaders: 'draft-7', legacyHeaders: false }));

  const authRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'AUTH_RATE_LIMITED', message: 'Too many attempts. Try again later.' } }
  });
  const researchRateLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 20,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'RESEARCH_RATE_LIMITED', message: 'Too many research requests. Try again later.' } }
  });

  app.get('/api/health', (_req, res) => res.status(200).json({ status: 'ok', service: 'interactx-api' }));
  app.get('/api/auth/csrf', (req, res) => res.status(200).json({ csrfToken: csrfToken(req) }));
  app.use(requireCsrf);

  app.post('/api/auth/register', authRateLimit, asyncRoute(async (req, res, next) => {
    const parsed = credentialsSchema.safeParse(req.body);
    if (!parsed.success) return next(Object.assign(new Error('Invalid registration details.'), { status: 400, details: parsed.error.flatten() }));
    const { email, password } = parsed.data;
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) return res.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'An account already exists for this email.' } });
    let user;
    try {
      user = await prisma.user.create({ data: { email, passwordHash: await hashPassword(password) } });
    } catch (error) {
      if (error.code === 'P2002') return res.status(409).json({ error: { code: 'EMAIL_IN_USE', message: 'An account already exists for this email.' } });
      throw error;
    }
    await establishSession(req, user.id);
    return res.status(201).json({ data: { user: publicUser(user), csrfToken: req.session.csrfToken } });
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
    return res.status(200).json({ data: { user: publicUser(user), csrfToken: req.session.csrfToken } });
  }));

  app.post('/api/auth/logout', asyncRoute(async (req, res) => {
    if (req.session) await destroySession(req);
    res.clearCookie('interactx.sid', { httpOnly: true, secure: isProduction, sameSite: 'lax' });
    return res.status(204).end();
  }));

  app.get('/api/auth/me', requireAuth, asyncRoute(async (req, res) => {
    const user = await prisma.user.findUnique({ where: { id: req.session.userId } });
    if (!user) return res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' } });
    return res.json({ data: { user: publicUser(user) } });
  }));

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

  app.post('/api/interactions/analyze', researchRateLimit, requireAuth, asyncRoute(async (req, res, next) => {
    const parsed = analysisSchema.safeParse(req.body);
    if (!parsed.success) return next(Object.assign(new Error('Invalid analysis request.'), { status: 400, details: parsed.error.flatten() }));
    const { drugAId, drugBId } = parsed.data;
    const drugA = drugsById.get(drugAId);
    const drugB = drugsById.get(drugBId);
    if (!drugA || !drugB) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'One or both drug IDs do not exist.' } });
    const analysis = analyzeInteraction(drugA, drugB);
    const research = await getResearchForPair(prisma, drugA, drugB, analysis);
    const aiExplanation = await generateBiologicalExplanation(prisma, analysis, research);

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
        aiExplanation
      }
    });

    return res.status(200).json({ data: { ...analysis, research, aiExplanation, historyId: savedHistory.id } });
  }));

  app.get('/api/history', requireAuth, asyncRoute(async (req, res) => {
    const limitParam = Number.parseInt(req.query.limit || '50', 10);
    const limit = Number.isInteger(limitParam) && limitParam >= 1 && limitParam <= 100 ? limitParam : 50;
    const records = await prisma.analysisHistory.findMany({
      where: { userId: req.session.userId },
      orderBy: { createdAt: 'desc' },
      take: limit
    });
    const items = records.map((record) => ({
      id: record.id,
      drugAId: record.drugAId,
      drugBId: record.drugBId,
      drugAName: record.drugAName,
      drugBName: record.drugBName,
      riskLevel: record.riskLevel,
      riskLabel: record.riskLabel,
      createdAt: record.createdAt,
      paperCount: Array.isArray(record.researchData?.papers) ? record.researchData.papers.length : 0,
      aiStatus: record.aiExplanation?.status || 'unavailable',
      aiSummary: record.aiExplanation?.summary || null
    }));
    return res.json({ data: items, total: items.length });
  }));

  app.get('/api/history/:id', requireAuth, asyncRoute(async (req, res) => {
    const record = await prisma.analysisHistory.findFirst({
      where: { id: req.params.id, userId: req.session.userId }
    });
    if (!record) return res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Analysis history entry not found.' } });
    return res.json({
      data: {
        historyId: record.id,
        createdAt: record.createdAt,
        ...record.analysisData,
        research: record.researchData,
        aiExplanation: record.aiExplanation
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

  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }));
  app.use((error, _req, res, _next) => {
    const status = Number.isInteger(error.status) ? error.status : error instanceof ResearchServiceError ? 502 : 500;
    if (status >= 500) console.error(error);
    res.status(status).json({ error: { code: status === 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST', message: status === 500 ? 'An unexpected server error occurred.' : error.message, ...(error.details ? { details: error.details } : {}) } });
  });

  return app;
}

module.exports = { createApp };
