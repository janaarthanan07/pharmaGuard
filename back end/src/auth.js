'use strict';

const crypto = require('node:crypto');
const argon2 = require('@node-rs/argon2');
const { z } = require('zod');

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;
const credentialsSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(12, 'Password must be at least 12 characters.').max(128)
});

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    preferredLanguage: user.preferredLanguage || 'en',
    createdAt: user.createdAt
  };
}

function newCsrfToken() {
  return crypto.randomBytes(32).toString('base64url');
}

function timingSafeMatch(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const leftBuffer = Buffer.from(left);
  const rightBuffer = Buffer.from(right);
  return leftBuffer.length === rightBuffer.length && crypto.timingSafeEqual(leftBuffer, rightBuffer);
}

function csrfToken(req) {
  if (!req.session.csrfToken) req.session.csrfToken = newCsrfToken();
  return req.session.csrfToken;
}

function requireCsrf(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  if (timingSafeMatch(req.get('x-csrf-token'), req.session.csrfToken)) return next();
  return res.status(403).json({ error: { code: 'CSRF_INVALID', message: 'A valid CSRF token is required.' } });
}

function requireAuth(req, res, next) {
  if (req.session.userId) return next();
  return res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'Please sign in to continue.' } });
}

function regenerateSession(req) {
  return new Promise((resolve, reject) => req.session.regenerate((error) => error ? reject(error) : resolve()));
}

function destroySession(req) {
  return new Promise((resolve, reject) => req.session.destroy((error) => error ? reject(error) : resolve()));
}

async function establishSession(req, userId) {
  await regenerateSession(req);
  req.session.userId = userId;
  req.session.csrfToken = newCsrfToken();
}

async function hashPassword(password) {
  return argon2.hash(password, { algorithm: argon2.Algorithm.Argon2id });
}

module.exports = {
  THIRTY_DAYS_MS,
  credentialsSchema,
  publicUser,
  csrfToken,
  requireCsrf,
  requireAuth,
  establishSession,
  destroySession,
  hashPassword,
  argon2
};
