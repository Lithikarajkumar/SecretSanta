'use strict';

const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');
const { SantaUser } = require('../models/SantaUser');

const COOKIE = 'ss_admin';
const AUDIENCE = 'secret-santa-admin';
const USER_COOKIE = 'ss_user';
const USER_AUDIENCE = 'secret-santa-user';

const sha256 = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest();

/** Constant-time string comparison (hashing first makes lengths equal). */
function safeEqual(a, b) {
  return crypto.timingSafeEqual(sha256(a), sha256(b));
}

/** Changes whenever that admin's username or password changes, so old sessions die. */
function credentialVersion(config, admin) {
  return crypto
    .createHmac('sha256', config.jwtSecret)
    .update(`${admin.username}\0${admin.password}`)
    .digest('base64url')
    .slice(0, 16);
}

/** Returns the matching admin or null. Checks every admin so timing reveals nothing. */
function checkCredentials(config, username, password) {
  let match = null;
  for (const admin of config.admins) {
    const userOk = safeEqual(username, admin.username);
    const passOk = safeEqual(password, admin.password);
    if (userOk && passOk && !match) match = admin;
  }
  return match;
}

function cookieOptions(config) {
  return {
    httpOnly: true,
    secure: config.isProd,
    sameSite: 'strict',
    path: '/api',
    maxAge: config.sessionHours * 3600 * 1000,
  };
}

function signSession(config, admin) {
  return jwt.sign({ sub: admin.username, cv: credentialVersion(config, admin) }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.sessionHours}h`,
    audience: AUDIENCE,
  });
}

/** Server-side guard for every admin API route. */
function requireAdmin(config) {
  return (req, res, next) => {
    const raw = req.cookies?.[COOKIE];
    if (!raw) return res.status(401).json({ error: 'Please sign in' });
    try {
      const claims = jwt.verify(raw, config.jwtSecret, { algorithms: ['HS256'], audience: AUDIENCE });
      const admin = config.admins.find((a) => a.username === claims.sub);
      if (!admin || claims.cv !== credentialVersion(config, admin)) throw new Error('stale');
      req.admin = { username: admin.username };
      next();
    } catch {
      res.status(401).json({ error: 'Your session expired. Please sign in again.' });
    }
  };
}

/** Changes whenever a participant's PIN changes, invalidating old participant sessions. */
function pinVersion(config, user) {
  return crypto
    .createHmac('sha256', config.jwtSecret)
    .update(`${String(user._id)}\0${String(user.pin ?? '')}`)
    .digest('base64url')
    .slice(0, 16);
}

function signUserSession(config, user) {
  return jwt.sign({ sub: String(user._id), pv: pinVersion(config, user) }, config.jwtSecret, {
    algorithm: 'HS256',
    expiresIn: `${config.sessionHours}h`,
    audience: USER_AUDIENCE,
  });
}

async function resolveParticipant(config, req) {
  const raw = req.cookies?.[USER_COOKIE];
  if (!raw) return null;
  const claims = jwt.verify(raw, config.jwtSecret, { algorithms: ['HS256'], audience: USER_AUDIENCE });
  if (!claims.sub || !/^[0-9a-fA-F]{24}$/.test(String(claims.sub))) throw new Error('invalid');
  const user = await SantaUser.findById(claims.sub, { _id: 1, name: 1, pin: 1, santaKey: 1 }).lean();
  if (!user || !safeEqual(claims.pv ?? '', pinVersion(config, user))) throw new Error('stale');
  return {
    id: String(user._id),
    name: user.name,
    santaKey: user.santaKey ? String(user.santaKey) : null,
  };
}

/** Server-side guard for logged-in participant routes. */
function requireParticipant(config) {
  return async (req, res, next) => {
    if (!req.cookies?.[USER_COOKIE]) return res.status(401).json({ error: 'Please sign in' });
    try {
      const participant = await resolveParticipant(config, req);
      if (!participant) return res.status(401).json({ error: 'Please sign in' });
      req.participant = participant;
      next();
    } catch (err) {
      if (err && (err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError' || err.message === 'stale' || err.message === 'invalid')) {
        return res.status(401).json({ error: 'Your session expired. Please sign in again.' });
      }
      next(err);
    }
  };
}

/** Allows either a logged-in participant or a logged-in admin. */
function requireParticipantOrAdmin(config) {
  return async (req, res, next) => {
    const adminRaw = req.cookies?.[COOKIE];
    if (adminRaw) {
      try {
        const claims = jwt.verify(adminRaw, config.jwtSecret, { algorithms: ['HS256'], audience: AUDIENCE });
        const admin = config.admins.find((a) => a.username === claims.sub);
        if (admin && claims.cv === credentialVersion(config, admin)) {
          req.viewer = { role: 'admin', username: admin.username };
          return next();
        }
      } catch {
        // Fall through and check participant session if admin cookie is invalid/expired.
      }
    }

    if (req.cookies?.[USER_COOKIE]) {
      try {
        const participant = await resolveParticipant(config, req);
        if (participant) {
          req.viewer = { role: 'participant', ...participant };
          return next();
        }
      } catch (err) {
        if (err && !(err.name === 'JsonWebTokenError' || err.name === 'TokenExpiredError' || err.message === 'stale' || err.message === 'invalid')) {
          return next(err);
        }
      }
    }

    return res.status(401).json({ error: 'Please sign in to view the task board.' });
  };
}

module.exports = {
  COOKIE,
  USER_COOKIE,
  safeEqual,
  checkCredentials,
  cookieOptions,
  signSession,
  signUserSession,
  requireAdmin,
  requireParticipant,
  requireParticipantOrAdmin,
};
