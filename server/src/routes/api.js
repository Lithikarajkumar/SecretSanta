'use strict';

const express = require('express');
const { z } = require('zod');
const { rateLimit } = require('express-rate-limit');
const { SantaUser } = require('../models/SantaUser');
const { Task } = require('../models/Task');
const { revealFor } = require('../services/assign');
const { clueFor } = require('../services/clue');
const { getSettings, updateSettings } = require('../models/Setting');
const adminUsers = require('../services/adminUsers');
const {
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
} = require('../middleware/auth');

const OBJECT_ID = /^[0-9a-fA-F]{24}$/; // Types.ObjectId.isValid() also accepts any 12-char string.

const emptyToUndefined = (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v === null ? undefined : v);

const loginBody = z.object({
  username: z.string().max(200),
  password: z.string().max(200),
});
const participantLoginBody = z.object({
  userId: z.string().regex(OBJECT_ID, 'Pick your name from the list'),
  pin: z.string().trim().min(1, 'Enter your PIN').max(50, 'PIN is too long'),
});
const taskBody = z.object({
  description: z.string().trim().min(1, 'Enter a task description').max(300, 'Task is too long (max 300 characters)'),
});
const optionalEmail = z.preprocess(
  emptyToUndefined,
  z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')).optional()
);
const optionalPin = z.preprocess(
  emptyToUndefined,
  z.string().trim().min(4, 'PIN must be at least 4 characters').max(20, 'PIN is too long').optional()
);
const newUserBody = z.object({
  name: z.string().trim().min(1, 'Name is required').max(100, 'Name is too long'),
  email: optionalEmail,
  pin: optionalPin,
  funnyTitle: z.string().trim().max(100, 'Funny title is too long').optional(),
  guessQuote: z.string().trim().max(500, 'Quote is too long').optional(),
});
/** Admin-facing shape of one person (never sent by public/participant APIs). */
const userView = (u) => ({
  id: String(u._id),
  name: u.name,
  email: u.email ?? null,
  pin: u.pin ?? null,
  funnyTitle: u.funnyTitle ?? null,
  guessQuote: u.guessQuote ?? null,
});
const editUserBody = z
  .object({
    name: newUserBody.shape.name.optional(),
    email: z
      .union([
        z.literal('').transform(() => null),
        z.null(),
        z.string().trim().toLowerCase().max(254).pipe(z.email('Enter a valid email address')),
      ])
      .optional(),
    pin: z.string().trim().min(4, 'PIN must be at least 4 characters').max(20, 'PIN is too long').optional(),
    funnyTitle: newUserBody.shape.funnyTitle,
    guessQuote: newUserBody.shape.guessQuote,
  })
  .refine((b) => Object.values(b).some((v) => v !== undefined), { message: 'Nothing to change' });
const santaKeyBody = z.object({
  santaKey: z.union([z.string().regex(OBJECT_ID, 'Pick a valid person'), z.null()]),
  password: z.string().max(200),
});

/**
 * storeFor(prefix) may return a shared store (MongoDB on Vercel); undefined
 * means express-rate-limit's in-memory store (one long-running server).
 */
function makeLimiter(storeFor) {
  return function limiter(name, limit, message, countOnly) {
    return rateLimit({
      store: storeFor ? storeFor(`${name}:`) : undefined,
      windowMs: 15 * 60 * 1000,
      limit,
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      skipSuccessfulRequests: true,
      ...(countOnly ? { requestWasSuccessful: (_req, res) => !countOnly.includes(res.statusCode) } : {}),
      message: { error: message },
    });
  };
}

/** Parse req.body with zod; on failure reply 400 with the first message. */
function parse(schema, req, res) {
  const r = schema.safeParse(req.body ?? {});
  if (!r.success) {
    res.status(400).json({ error: r.error.issues[0]?.message || 'Invalid input' });
    return null;
  }
  return r.data;
}

function apiRoutes(config, { storeFor } = {}) {
  const limiter = makeLimiter(storeFor);
  const router = express.Router();

  router.get('/health', (req, res) => res.json({ ok: true }));

  // ---- Auth ----------------------------------------------------------------
  // Per-IP limit, plus a global cap on failed sign-ins that cannot be dodged by
  // spoofing X-Forwarded-For (e.g. calling the API host directly).
  const loginGlobal = rateLimit({
    store: storeFor ? storeFor('login-all:') : undefined,
    windowMs: 15 * 60 * 1000,
    limit: 30,
    skipSuccessfulRequests: true,
    keyGenerator: () => 'all-clients',
    standardHeaders: false,
    legacyHeaders: false,
    message: { error: 'Sign-in is paused for a few minutes after too many failed attempts. Try again later.' },
  });
  router.post('/auth/login', loginGlobal, limiter('login', 10, 'Too many sign-in attempts. Try again in 15 minutes.'), (req, res) => {
    const body = parse(loginBody, req, res);
    if (!body) return;
    const admin = checkCredentials(config, body.username.trim(), body.password);
    if (!admin) return res.status(401).json({ error: 'Wrong username or password' });
    res.cookie(COOKIE, signSession(config, admin), cookieOptions(config));
    res.json({ username: admin.username });
  });

  router.post('/auth/logout', (req, res) => {
    const { maxAge, ...opts } = cookieOptions(config); // eslint-disable-line no-unused-vars
    res.clearCookie(COOKIE, opts);
    res.status(204).end();
  });

  router.get('/auth/me', requireAdmin(config), (req, res) => res.json({ username: req.admin.username }));

  // ---- Admin (server-side protected) ---------------------------------------
  const admin = express.Router();
  admin.use(requireAdmin(config));

  admin.get('/settings', async (req, res) => res.json(await getSettings()));
  admin.put('/settings', async (req, res) => {
    const body = parse(z.object({ showQuoteClue: z.boolean() }), req, res);
    if (!body) return;
    res.json(await updateSettings(body));
  });

  // Admins see who gifts whom; participant/public APIs never expose this.
  admin.get('/users', async (req, res) => {
    const users = await SantaUser.find({}, { name: 1, email: 1, pin: 1, santaKey: 1, funnyTitle: 1, guessQuote: 1 })
      .sort({ name: 1 })
      .lean();
    const nameById = new Map(users.map((u) => [String(u._id), u.name]));
    res.json(
      users.map((u) => {
        const santaKey = u.santaKey ? String(u.santaKey) : null;
        return {
          id: String(u._id),
          name: u.name,
          email: u.email ?? null,
          pin: u.pin ?? null,
          funnyTitle: u.funnyTitle ?? null,
          guessQuote: u.guessQuote ?? null,
          santaKey,
          gifteeName: santaKey ? (nameById.get(santaKey) ?? null) : null,
        };
      })
    );
  });

  admin.post('/users', async (req, res) => {
    const body = parse(newUserBody, req, res);
    if (!body) return;
    const payload = { name: body.name };
    if (body.email !== undefined) payload.email = body.email;
    if (body.pin !== undefined) payload.pin = body.pin;
    if (body.funnyTitle !== undefined) payload.funnyTitle = body.funnyTitle;
    if (body.guessQuote !== undefined) payload.guessQuote = body.guessQuote;
    try {
      const u = await SantaUser.create(payload);
      res.status(201).json(userView(u));
    } catch (err) {
      if (err && err.code === 11000) {
        const msg = err.keyPattern && err.keyPattern.name
          ? 'Someone with that name is already registered.'
          : 'Someone with that email is already registered.';
        return res.status(409).json({ error: msg });
      }
      throw err;
    }
  });

  /** 404 unless :id is a well-formed ObjectId (Mongoose would throw a CastError). */
  const validId = (req, res, next) => (OBJECT_ID.test(req.params.id) ? next() : res.status(404).json({ error: 'That person no longer exists.' }));

  admin.patch('/users/:id', validId, async (req, res) => {
    const body = parse(editUserBody, req, res);
    if (!body) return;
    const u = await adminUsers.updateUser(req.params.id, body);
    res.json(userView(u));
  });

  admin.delete('/users/:id', validId, async (req, res) => {
    res.json(await adminUsers.deleteUser(req.params.id));
  });

  // Only wrong passwords (403) count; refused changes (409 taken, 400 self) do not.
  const keyLimiter = limiter('santakey', 10, 'Too many wrong santaKey passwords. Try again in 15 minutes.', [403]);
  /** Every santaKey change needs SANTAKEY_PASSWORD on top of the admin session. */
  const checkKeyPassword = (req, res) => {
    if (!config.santaKeyPassword) {
      res.status(403).json({ error: 'Changing santaKeys is turned off. Set SANTAKEY_PASSWORD in the server .env to enable it.' });
      return false;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!safeEqual(password, config.santaKeyPassword)) {
      res.status(403).json({ error: 'Wrong santaKey password.' });
      return false;
    }
    return true;
  };

  admin.put('/users/:id/santa-key', validId, keyLimiter, async (req, res) => {
    const body = parse(santaKeyBody, req, res);
    if (!body || !checkKeyPassword(req, res)) return;
    res.json(await adminUsers.changeSantaKey(req.params.id, body.santaKey));
  });

  /** Typed confirmation so a stray click or replayed request cannot wipe the list. */
  const DELETE_ALL_PHRASE = 'DELETE ALL';
  admin.post('/users/delete-all', keyLimiter, async (req, res) => {
    const body = parse(z.object({ password: z.string().max(200), confirm: z.string().max(50) }), req, res);
    if (!body || !checkKeyPassword(req, res)) return;
    if (body.confirm !== DELETE_ALL_PHRASE) {
      return res.status(400).json({ error: `Type ${DELETE_ALL_PHRASE} to confirm.` });
    }
    res.json(await adminUsers.deleteAllUsers());
  });

  admin.post('/santa-keys/reset', keyLimiter, async (req, res) => {
    const body = parse(z.object({ password: z.string().max(200) }), req, res);
    if (!body || !checkKeyPassword(req, res)) return;
    res.json(await adminUsers.resetAllSantaKeys());
  });

  // Admin-only: sees who assigned every task alongside who received it.
  admin.get('/tasks', async (req, res) => {
    const [tasks, users] = await Promise.all([
      Task.find({}, { _id: 1, santaId: 1, assigneeId: 1, description: 1, createdAt: 1, updatedAt: 1 })
        .sort({ updatedAt: -1 })
        .lean(),
      SantaUser.find({}, { _id: 1, name: 1 }).lean(),
    ]);
    const nameById = new Map(users.map((u) => [String(u._id), u.name]));
    res.json(
      tasks.map((t) => ({
        id: String(t._id),
        description: t.description,
        assignedById: String(t.santaId),
        assignedByName: nameById.get(String(t.santaId)) ?? 'Unknown',
        assigneeId: String(t.assigneeId),
        assigneeName: nameById.get(String(t.assigneeId)) ?? 'Unknown',
        createdAt: t.createdAt,
        updatedAt: t.updatedAt,
      }))
    );
  });

  admin.delete('/tasks/:id', validId, async (req, res) => {
    const deleted = await Task.findByIdAndDelete(req.params.id).lean();
    if (!deleted) return res.status(404).json({ error: 'That task no longer exists.' });
    res.json({ deleted: String(deleted._id) });
  });

  router.use('/admin', admin);

  // ---- Participant login, assigned child & task ----------------------------
  const participantPinLimiter = rateLimit({
    store: storeFor ? storeFor('participant-pin:') : undefined,
    windowMs: 15 * 60 * 1000,
    limit: 8,
    skipSuccessfulRequests: true,
    keyGenerator: (req) => (OBJECT_ID.test(String(req.body?.userId || '')) ? String(req.body.userId) : 'invalid'),
    standardHeaders: 'draft-8',
    legacyHeaders: false,
    message: { error: 'Too many wrong PIN attempts for this person. Try again in 15 minutes.' },
  });

  // Public list of participant names for the login dropdown (never exposes PINs, emails, or matches).
  router.get('/participant/roster', async (req, res) => {
    const users = await SantaUser.find({}, { _id: 1, name: 1 }).sort({ name: 1 }).lean();
    res.json(users.map((u) => ({ id: String(u._id), name: u.name })));
  });

  router.post(
    '/participant/login',
    loginGlobal,
    limiter('participant-login', 15, 'Too many sign-in attempts. Try again in 15 minutes.'),
    participantPinLimiter,
    async (req, res) => {
      const body = parse(participantLoginBody, req, res);
      if (!body) return;
      const user = await SantaUser.findById(body.userId, { _id: 1, name: 1, pin: 1 }).lean();
      const pinOk = safeEqual(body.pin.trim(), user?.pin ?? '');
      if (!user || !user.pin || !pinOk) return res.status(401).json({ error: 'Wrong name or PIN' });
      res.cookie(USER_COOKIE, signUserSession(config, user), cookieOptions(config));
      res.json({ id: String(user._id), name: user.name });
    }
  );

  router.post('/participant/logout', (req, res) => {
    const { maxAge, ...opts } = cookieOptions(config); // eslint-disable-line no-unused-vars
    res.clearCookie(USER_COOKIE, opts);
    res.status(204).end();
  });

  async function buildParticipantState(participantId, participantName, santaKey) {
    let assignedChild = null;
    let myTask = null;
    let clue = null;
    if (santaKey) {
      const [child, task, c] = await Promise.all([
        SantaUser.findById(santaKey, { _id: 1, name: 1 }).lean(),
        Task.findOne({ santaId: participantId }, { _id: 1, description: 1, updatedAt: 1 }).lean(),
        clueFor(participantId),
      ]);
      assignedChild = child ? { id: String(child._id), name: child.name } : null;
      myTask = task ? { id: String(task._id), description: task.description, updatedAt: task.updatedAt } : null;
      clue = c;
    }
    return {
      user: { id: participantId, name: participantName },
      assignedChild,
      myTask,
      clue,
    };
  }

  router.get('/participant/me', requireParticipant(config), async (req, res) => {
    const p = req.participant;
    res.json(await buildParticipantState(p.id, p.name, p.santaKey));
  });

  router.post('/participant/reveal', requireParticipant(config), async (req, res) => {
    const p = req.participant;
    await revealFor(p.id);
    const updated = await SantaUser.findById(p.id, { _id: 1, name: 1, santaKey: 1 }).lean();
    res.json(await buildParticipantState(p.id, updated?.name ?? p.name, updated?.santaKey ? String(updated.santaKey) : null));
  });

  router.put('/participant/task', requireParticipant(config), async (req, res) => {
    const body = parse(taskBody, req, res);
    if (!body) return;
    const p = req.participant;
    if (!p.santaKey) {
      return res.status(409).json({ error: 'Reveal your assigned child first before assigning a task.' });
    }
    const child = await SantaUser.findById(p.santaKey, { _id: 1, name: 1 }).lean();
    if (!child) {
      return res.status(409).json({ error: 'Your assigned child is no longer registered. Please contact the admin.' });
    }
    const task = await Task.findOneAndUpdate(
      { santaId: p.id },
      { $set: { assigneeId: child._id, description: body.description } },
      { upsert: true, returnDocument: 'after', runValidators: true }
    ).lean();
    res.json({
      id: String(task._id),
      description: task.description,
      updatedAt: task.updatedAt,
    });
  });

  router.delete('/participant/task', requireParticipant(config), async (req, res) => {
    await Task.deleteOne({ santaId: req.participant.id });
    res.status(204).end();
  });

  // ---- Shared Task Board (logged-in participants and admins) ---------------
  // Strictly omits santaId/assignedBy so nobody except admins knows who assigned a task.
  router.get('/tasks', requireParticipantOrAdmin(config), async (req, res) => {
    const [tasks, users] = await Promise.all([
      Task.find({}, { _id: 1, assigneeId: 1, description: 1, updatedAt: 1 }).sort({ updatedAt: -1 }).lean(),
      SantaUser.find({}, { _id: 1, name: 1 }).lean(),
    ]);
    const nameById = new Map(users.map((u) => [String(u._id), u.name]));
    res.json(
      tasks.map((t) => ({
        id: String(t._id),
        description: t.description,
        assigneeId: String(t.assigneeId),
        assigneeName: nameById.get(String(t.assigneeId)) ?? 'Unknown',
        updatedAt: t.updatedAt,
      }))
    );
  });

  return router;
}

module.exports = { apiRoutes };
