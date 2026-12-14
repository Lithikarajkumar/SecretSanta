'use strict';

/**
 * HTTP-level tests with the Mongoose model mocked, so no MongoDB is needed.
 * The real-database concurrency tests live in assign.int.test.js.
 */
const request = require('supertest');
const { Types } = require('mongoose');
const { createApp } = require('../src/app');
const { SantaUser, randomObjectId } = require('../src/models/SantaUser');
const { Task } = require('../src/models/Task');
const { Setting } = require('../src/models/Setting');
const adminUsers = require('../src/services/adminUsers');
const { testConfig, q } = require('./helpers');

const config = testConfig();
const app = createApp(config, { clientDist: '/nonexistent' });
const ORIGIN = config.appOrigin;

afterEach(() => jest.restoreAllMocks());

async function login() {
  const res = await request(app)
    .post('/api/auth/login')
    .set('Origin', ORIGIN)
    .send({ username: 'admin', password: 'a-very-long-password' });
  expect(res.status).toBe(200);
  return res.headers['set-cookie'][0].split(';')[0];
}

describe('security basics', () => {
  test('health works and API responses are no-store with no-referrer', async () => {
    const res = await request(app).get('/api/health');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect(res.headers['cache-control']).toMatch(/no-store/);
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-powered-by']).toBeUndefined();
  });

  test('POST without a matching Origin is rejected (CSRF)', async () => {
    const res = await request(app).post('/api/participant/login').set('Origin', 'https://evil.example').send({ userId: 'x', pin: '1234' });
    expect(res.status).toBe(403);
  });

  test('malformed JSON gets a clean 400', async () => {
    const res = await request(app)
      .post('/api/participant/login')
      .set('Origin', ORIGIN)
      .set('Content-Type', 'application/json')
      .send('{"pin":');
    expect(res.status).toBe(400);
    expect(res.text).not.toMatch(/at .*\.js/);
  });

  test('unexpected errors never leak a stack trace', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    jest.spyOn(SantaUser, 'find').mockImplementation(() => {
      throw new Error('boom /secret/path.js');
    });
    const res = await request(app).get('/api/participant/roster');
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/boom|secret|\.js/);
  });
});

describe('admin auth', () => {
  test('wrong password is rejected', async () => {
    const res = await request(app).post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: 'nope' });
    expect(res.status).toBe(401);
    expect(res.headers['set-cookie']).toBeUndefined();
  });

  test('login sets an httpOnly SameSite=Strict cookie', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ username: 'admin', password: 'a-very-long-password' });
    expect(res.status).toBe(200);
    const c = res.headers['set-cookie'][0];
    expect(c).toMatch(/HttpOnly/);
    expect(c).toMatch(/SameSite=Strict/);
  });

  test('admin API requires a session', async () => {
    expect((await request(app).get('/api/admin/users')).status).toBe(401);
    expect((await request(app).post('/api/admin/users').set('Origin', ORIGIN).send({ name: 'A', email: 'a@x.io' })).status).toBe(401);
    expect((await request(app).get('/api/admin/users').set('Cookie', 'ss_admin=forged')).status).toBe(401);
  });

  test('a session dies when the admin password changes', async () => {
    const cookie = await login();
    const other = createApp(testConfig({ ADMIN1_PASSWORD: 'changed-long-password' }), { clientDist: '/nonexistent' });
    expect((await request(other).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(200);
  });
});

describe('two admins', () => {
  test('the second admin can sign in and use the admin API', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ username: 'elf', password: 'another-long-password' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ username: 'elf' });
    const cookie = res.headers['set-cookie'][0].split(';')[0];
    jest.spyOn(SantaUser, 'find').mockReturnValue(q([]));
    expect((await request(app).get('/api/admin/users').set('Cookie', cookie)).status).toBe(200);
  });

  test("one admin's password does not work for the other username", async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .set('Origin', ORIGIN)
      .send({ username: 'elf', password: 'a-very-long-password' });
    expect(res.status).toBe(401);
  });

  test('admin 2 is optional, but needs both values and a different username', () => {
    expect(() => testConfig({ ADMIN2_USERNAME: '', ADMIN2_PASSWORD: '' })).not.toThrow();
    expect(testConfig({ ADMIN2_USERNAME: '', ADMIN2_PASSWORD: '' }).admins).toHaveLength(1);
    expect(() => testConfig({ ADMIN2_PASSWORD: '' })).toThrow(/ADMIN2/);
    expect(() => testConfig({ ADMIN2_USERNAME: 'admin' })).toThrow(/differ/);
    expect(() => testConfig({ ADMIN1_PASSWORD: 'short', ADMIN2_PASSWORD: 'tiny' })).not.toThrow();
    expect(() => testConfig({ ADMIN1_PASSWORD: '' })).toThrow(/ADMIN1_PASSWORD/);
  });
});

describe('admin users', () => {
  test('lists users with PINs, santaKey and giftee name', async () => {
    const cookie = await login();
    const a = randomObjectId();
    const b = randomObjectId();
    jest.spyOn(SantaUser, 'find').mockReturnValue(
      q([
        { _id: a, name: 'Alice', email: 'a@x.io', pin: '1234', santaKey: b, funnyTitle: 'Pixel Pandit', guessQuote: 'Guess me' },
        { _id: b, name: 'Bob', pin: '5678' },
      ])
    );
    const res = await request(app).get('/api/admin/users').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      { id: String(a), name: 'Alice', email: 'a@x.io', pin: '1234', funnyTitle: 'Pixel Pandit', guessQuote: 'Guess me', santaKey: String(b), gifteeName: 'Bob' },
      { id: String(b), name: 'Bob', email: null, pin: '5678', funnyTitle: null, guessQuote: null, santaKey: null, gifteeName: null },
    ]);
  });

  test('adds a user with name only or optional email and pin', async () => {
    const cookie = await login();
    const id = randomObjectId();
    const create = jest.spyOn(SantaUser, 'create').mockResolvedValue({ _id: id, name: 'Bob', email: 'bob@x.io', pin: '4321' });
    const res = await request(app)
      .post('/api/admin/users')
      .set('Origin', ORIGIN)
      .set('Cookie', cookie)
      .send({ name: '  Bob ', email: ' BOB@x.io ', pin: ' 4321 ' });
    expect(res.status).toBe(201);
    expect(create).toHaveBeenCalledWith({ name: 'Bob', email: 'bob@x.io', pin: '4321' });
    expect(res.body.id).toBe(String(id));
    expect(res.body.pin).toBe('4321');
  });

  test('accepts optional funnyTitle and guessQuote, and limits their length', async () => {
    const cookie = await login();
    const id = randomObjectId();
    const create = jest
      .spyOn(SantaUser, 'create')
      .mockResolvedValue({ _id: id, name: 'Bob', email: 'bob@x.io', pin: '9999', funnyTitle: 'Score Doctor', guessQuote: 'Hi' });
    const send = (body) => request(app).post('/api/admin/users').set('Origin', ORIGIN).set('Cookie', cookie).send(body);
    const res = await send({ name: 'Bob', email: 'bob@x.io', funnyTitle: ' Score Doctor ', guessQuote: 'Hi' });
    expect(res.status).toBe(201);
    expect(create).toHaveBeenCalledWith({ name: 'Bob', email: 'bob@x.io', funnyTitle: 'Score Doctor', guessQuote: 'Hi' });
    expect(res.body).toEqual({ id: String(id), name: 'Bob', email: 'bob@x.io', pin: '9999', funnyTitle: 'Score Doctor', guessQuote: 'Hi' });
    expect((await send({ name: 'Bob', email: 'b2@x.io', funnyTitle: 'x'.repeat(101) })).status).toBe(400);
    expect((await send({ name: 'Bob', email: 'b2@x.io', guessQuote: 'x'.repeat(501) })).status).toBe(400);
  });

  test('validates name, optional email, and optional pin', async () => {
    const cookie = await login();
    const send = (body) => request(app).post('/api/admin/users').set('Origin', ORIGIN).set('Cookie', cookie).send(body);
    expect((await send({ name: '', email: 'a@x.io' })).status).toBe(400);
    expect((await send({ name: 'A', email: 'not-an-email' })).status).toBe(400);
    expect((await send({ name: 'A', pin: '123' })).status).toBe(400);
    expect((await send({ name: { $gt: '' }, email: 'a@x.io' })).status).toBe(400);
  });

  test('duplicate email or name gives a friendly 409', async () => {
    const cookie = await login();
    jest.spyOn(SantaUser, 'create').mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000 }));
    const res = await request(app).post('/api/admin/users').set('Origin', ORIGIN).set('Cookie', cookie).send({ name: 'A', email: 'a@x.io' });
    expect(res.status).toBe(409);

    jest.spyOn(SantaUser, 'create').mockRejectedValueOnce(Object.assign(new Error('dup'), { code: 11000, keyPattern: { name: 1 } }));
    const res2 = await request(app).post('/api/admin/users').set('Origin', ORIGIN).set('Cookie', cookie).send({ name: 'A' });
    expect(res2.status).toBe(409);
    expect(res2.body.error).toMatch(/name/);
  });
});

describe('login brute-force protection', () => {
  test('failed sign-ins are capped globally, whatever X-Forwarded-For says', async () => {
    const app2 = createApp(testConfig({ TRUST_PROXY: 'true' }), { clientDist: '/nonexistent' });
    const attempt = (i, password = 'wrong') =>
      request(app2)
        .post('/api/auth/login')
        .set('Origin', ORIGIN)
        .set('X-Forwarded-For', `203.0.113.${i}`) // a new fake IP every time
        .send({ username: 'admin', password });
    for (let i = 0; i < 30; i++) expect((await attempt(i)).status).toBe(401);
    const blocked = await attempt(99, 'a-very-long-password');
    expect(blocked.status).toBe(429);
  });
});

describe('edit, delete and santaKey change', () => {
  const id = () => String(randomObjectId());

  test('all require an admin session', async () => {
    const x = id();
    expect((await request(app).patch(`/api/admin/users/${x}`).set('Origin', ORIGIN).send({ name: 'A' })).status).toBe(401);
    expect((await request(app).delete(`/api/admin/users/${x}`).set('Origin', ORIGIN)).status).toBe(401);
    expect((await request(app).put(`/api/admin/users/${x}/santa-key`).set('Origin', ORIGIN).send({ santaKey: null, password: 'key-secret' })).status).toBe(401);
  });

  test('edit validates and saves', async () => {
    const cookie = await login();
    const x = id();
    const spy = jest.spyOn(adminUsers, 'updateUser');
    const send = (body, target = x) => request(app).patch(`/api/admin/users/${target}`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
    expect((await send({})).status).toBe(400);
    expect((await send({ email: 'nope' })).status).toBe(400);
    expect((await send({ name: 'A' }, 'not-an-id')).status).toBe(404);
    jest.spyOn(SantaUser, 'findByIdAndUpdate').mockReturnValue(q({ _id: x, name: 'New', email: 'n@x.io' }));
    const res = await send({ name: ' New ', email: 'N@x.io' });
    expect(res.status).toBe(200);
    expect(spy).toHaveBeenCalledWith(x, { name: 'New', email: 'n@x.io' });
  });

  test('santaKey change needs the extra password', async () => {
    const cookie = await login();
    const x = id();
    const change = jest.spyOn(adminUsers, 'changeSantaKey').mockResolvedValue({ santaKey: null, gifteeName: null, other: null });
    const put = (body) => request(app).put(`/api/admin/users/${x}/santa-key`).set('Origin', ORIGIN).set('Cookie', cookie).send(body);
    expect((await put({ santaKey: null, password: 'wrong' })).status).toBe(403);
    expect((await put({ santaKey: 'bad', password: 'key-secret' })).status).toBe(400);
    expect(change).not.toHaveBeenCalled();
    expect((await put({ santaKey: null, password: 'key-secret' })).status).toBe(200);
    expect(change).toHaveBeenCalledWith(x, null);
  });

  test('delete all users needs the extra password and the typed phrase', async () => {
    const cookie = await login();
    const del = jest.spyOn(adminUsers, 'deleteAllUsers').mockResolvedValue({ deleted: 5 });
    const post = (body) => request(app).post('/api/admin/users/delete-all').set('Origin', ORIGIN).set('Cookie', cookie).send(body);
    expect((await request(app).post('/api/admin/users/delete-all').set('Origin', ORIGIN).send({ password: 'key-secret', confirm: 'DELETE ALL' })).status).toBe(401);
    expect((await post({ password: 'nope', confirm: 'DELETE ALL' })).status).toBe(403);
    expect((await post({ password: 'key-secret', confirm: 'delete all' })).status).toBe(400);
    expect(del).not.toHaveBeenCalled();
    const ok = await post({ password: 'key-secret', confirm: 'DELETE ALL' });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ deleted: 5 });
  });

  test('reset all santaKeys needs the extra password', async () => {
    const cookie = await login();
    const reset = jest.spyOn(adminUsers, 'resetAllSantaKeys').mockResolvedValue({ cleared: 3 });
    const post = (body) => request(app).post('/api/admin/santa-keys/reset').set('Origin', ORIGIN).set('Cookie', cookie).send(body);
    expect((await request(app).post('/api/admin/santa-keys/reset').set('Origin', ORIGIN).send({ password: 'key-secret' })).status).toBe(401);
    expect((await post({ password: 'nope' })).status).toBe(403);
    expect(reset).not.toHaveBeenCalled();
    const ok = await post({ password: 'key-secret' });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ cleared: 3 });
  });

  test('only wrong santaKey passwords count toward the lockout', async () => {
    const fresh = createApp(testConfig(), { clientDist: '/nonexistent' }); // own rate-limit counters
    const res = await request(fresh).post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: 'a-very-long-password' });
    const cookie = res.headers['set-cookie'][0].split(';')[0];
    jest.spyOn(adminUsers, 'changeSantaKey').mockRejectedValue(Object.assign(new Error('taken'), { status: 409, expose: true }));
    const put = (password) =>
      request(fresh).put(`/api/admin/users/${id()}/santa-key`).set('Origin', ORIGIN).set('Cookie', cookie).send({ santaKey: null, password });
    for (let i = 0; i < 12; i++) expect((await put('key-secret')).status).toBe(409);
    for (let i = 0; i < 10; i++) expect((await put('wrong')).status).toBe(403);
    expect((await put('key-secret')).status).toBe(429);
  });

  test('santaKey change is off when SANTAKEY_PASSWORD is unset', async () => {
    const off = createApp(testConfig({ SANTAKEY_PASSWORD: '' }), { clientDist: '/nonexistent' });
    const res = await request(off).post('/api/auth/login').set('Origin', ORIGIN).send({ username: 'admin', password: 'a-very-long-password' });
    const cookie = res.headers['set-cookie'][0].split(';')[0];
    const put = await request(off).put(`/api/admin/users/${id()}/santa-key`).set('Origin', ORIGIN).set('Cookie', cookie).send({ santaKey: null, password: '' });
    expect(put.status).toBe(403);
    expect(put.body.error).toMatch(/turned off/);
  });
});

describe('participant auth, reveal & tasks', () => {
  async function participantLogin(userId, pin, targetApp = app) {
    jest.spyOn(SantaUser, 'findById').mockReturnValueOnce(q({ _id: userId, name: 'Alice', pin }));
    const res = await request(targetApp).post('/api/participant/login').set('Origin', ORIGIN).send({ userId: String(userId), pin });
    expect(res.status).toBe(200);
    return res.headers['set-cookie'][0].split(';')[0];
  }

  test('roster returns only id and name (never PIN, email, or santaKey)', async () => {
    const a = randomObjectId();
    const find = jest.spyOn(SantaUser, 'find').mockReturnValue(q([{ _id: a, name: 'Alice' }]));
    const res = await request(app).get('/api/participant/roster');
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: String(a), name: 'Alice' }]);
    expect(find.mock.calls[0][1]).toEqual({ _id: 1, name: 1 });
  });

  test('participant login checks PIN, sets HttpOnly cookie, and invalidates if PIN changes', async () => {
    const a = randomObjectId();
    jest.spyOn(SantaUser, 'findById').mockReturnValueOnce(q({ _id: a, name: 'Alice', pin: '1234' }));
    const bad = await request(app).post('/api/participant/login').set('Origin', ORIGIN).send({ userId: String(a), pin: '0000' });
    expect(bad.status).toBe(401);

    const cookie = await participantLogin(a, '1234');
    expect(cookie).toMatch(/^ss_user=/);

    // If PIN changes in DB, existing session cookie is immediately rejected.
    jest.spyOn(SantaUser, 'findById').mockReturnValueOnce(q({ _id: a, name: 'Alice', pin: '9999' }));
    const stale = await request(app).get('/api/participant/me').set('Cookie', cookie);
    expect(stale.status).toBe(401);
  });

  test('logged-in participant sees assigned child, clue, and own task', async () => {
    const me = randomObjectId();
    const giftee = randomObjectId();
    const cookie = await participantLogin(me, '1234');

    jest
      .spyOn(SantaUser, 'findById')
      .mockReturnValueOnce(q({ _id: me, name: 'Alice', pin: '1234', santaKey: giftee })) // requireParticipant
      .mockReturnValueOnce(q({ _id: giftee, name: 'Carla' })); // child lookup
    jest.spyOn(Task, 'findOne').mockReturnValueOnce(q({ _id: randomObjectId(), description: 'Wear a Santa hat', updatedAt: '2026-12-14T00:00:00.000Z' }));
    jest.spyOn(Setting, 'findById').mockReturnValueOnce(q({ _id: 'app', showQuoteClue: true }));
    jest.spyOn(SantaUser, 'findOne').mockReturnValueOnce(q({ funnyTitle: 'Score Doctor', guessQuote: 'Guess me' }));

    const res = await request(app).get('/api/participant/me').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      user: { id: String(me), name: 'Alice' },
      assignedChild: { id: String(giftee), name: 'Carla' },
      myTask: { id: expect.any(String), description: 'Wear a Santa hat', updatedAt: '2026-12-14T00:00:00.000Z' },
      clue: { drawn: true, title: 'Score Doctor', quote: 'Guess me' },
    });
  });

  test('participant reveal assigns child on first call', async () => {
    const me = randomObjectId();
    const giftee = randomObjectId();
    const cookie = await participantLogin(me, '1234');

    jest
      .spyOn(SantaUser, 'findById')
      .mockReturnValueOnce(q({ _id: me, name: 'Alice', pin: '1234' })) // requireParticipant
      .mockReturnValueOnce(q({ _id: giftee, name: 'Bob' })) // revealFor -> nameOf
      .mockReturnValueOnce(q({ _id: me, name: 'Alice', santaKey: giftee })) // updated me
      .mockReturnValueOnce(q({ _id: giftee, name: 'Bob' })); // buildParticipantState -> child
    jest.spyOn(SantaUser, 'find').mockReturnValueOnce(q([{ _id: me }, { _id: giftee }]));
    jest.spyOn(SantaUser, 'findOneAndUpdate').mockReturnValueOnce(q({ _id: me }));
    jest.spyOn(Task, 'findOne').mockReturnValueOnce(q(null));
    jest.spyOn(Setting, 'findById').mockReturnValueOnce(q(null));

    const res = await request(app).post('/api/participant/reveal').set('Origin', ORIGIN).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body.assignedChild).toEqual({ id: String(giftee), name: 'Bob' });
    expect(res.body.myTask).toBeNull();
  });

  test('participant can assign/replace and delete one task for their assigned child', async () => {
    const me = randomObjectId();
    const giftee = randomObjectId();
    const cookie = await participantLogin(me, '1234');

    // Refused if santaKey not yet revealed.
    jest.spyOn(SantaUser, 'findById').mockReturnValueOnce(q({ _id: me, name: 'Alice', pin: '1234' }));
    const noChild = await request(app)
      .put('/api/participant/task')
      .set('Origin', ORIGIN)
      .set('Cookie', cookie)
      .send({ description: 'Sing a carol' });
    expect(noChild.status).toBe(409);

    // Upsert task when child exists.
    const taskId = randomObjectId();
    jest
      .spyOn(SantaUser, 'findById')
      .mockReturnValueOnce(q({ _id: me, name: 'Alice', pin: '1234', santaKey: giftee }))
      .mockReturnValueOnce(q({ _id: giftee, name: 'Bob' }));
    const upsert = jest
      .spyOn(Task, 'findOneAndUpdate')
      .mockReturnValueOnce(q({ _id: taskId, description: 'Sing a carol', updatedAt: '2026-12-14T10:00:00.000Z' }));
    const saved = await request(app)
      .put('/api/participant/task')
      .set('Origin', ORIGIN)
      .set('Cookie', cookie)
      .send({ description: '  Sing a carol  ' });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ id: String(taskId), description: 'Sing a carol', updatedAt: '2026-12-14T10:00:00.000Z' });
    expect(upsert.mock.calls[0][0]).toEqual({ santaId: String(me) });
    expect(upsert.mock.calls[0][1]).toEqual({ $set: { assigneeId: giftee, description: 'Sing a carol' } });

    // Delete task.
    jest.spyOn(SantaUser, 'findById').mockReturnValueOnce(q({ _id: me, name: 'Alice', pin: '1234', santaKey: giftee }));
    const del = jest.spyOn(Task, 'deleteOne').mockResolvedValueOnce({ deletedCount: 1 });
    const removed = await request(app).delete('/api/participant/task').set('Origin', ORIGIN).set('Cookie', cookie);
    expect(removed.status).toBe(204);
    expect(del).toHaveBeenCalledWith({ santaId: String(me) });
  });

  test('shared task board requires login and hides who assigned each task', async () => {
    expect((await request(app).get('/api/tasks')).status).toBe(401);

    const a = randomObjectId();
    const b = randomObjectId();
    const tId = randomObjectId();
    const cookie = await participantLogin(a, '1234');

    jest.spyOn(SantaUser, 'findById').mockReturnValueOnce(q({ _id: a, name: 'Alice', pin: '1234' })); // requireParticipantOrAdmin
    const taskFind = jest
      .spyOn(Task, 'find')
      .mockReturnValueOnce(q([{ _id: tId, assigneeId: b, description: 'Bring cookies', updatedAt: '2026-12-14T12:00:00.000Z' }]));
    jest.spyOn(SantaUser, 'find').mockReturnValueOnce(q([{ _id: a, name: 'Alice' }, { _id: b, name: 'Bob' }]));

    const res = await request(app).get('/api/tasks').set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        id: String(tId),
        description: 'Bring cookies',
        assigneeId: String(b),
        assigneeName: 'Bob',
        updatedAt: '2026-12-14T12:00:00.000Z',
      },
    ]);
    // Verify santaId is never projected or exposed on the shared task board.
    expect(taskFind.mock.calls[0][1]).toEqual({ _id: 1, assigneeId: 1, description: 1, updatedAt: 1 });
    expect(res.body[0].assignedById).toBeUndefined();
    expect(res.body[0].assignedByName).toBeUndefined();
    expect(res.body[0].santaId).toBeUndefined();
  });

  test('admin tasks endpoint reveals who assigned each task (and blocks participants)', async () => {
    const a = randomObjectId();
    const b = randomObjectId();
    const tId = randomObjectId();
    const userCookie = await participantLogin(a, '1234');
    expect((await request(app).get('/api/admin/tasks').set('Cookie', userCookie)).status).toBe(401);

    const adminCookie = await login();
    jest
      .spyOn(Task, 'find')
      .mockReturnValueOnce(q([{ _id: tId, santaId: a, assigneeId: b, description: 'Bring cookies', createdAt: '2026-12-14T10:00:00.000Z', updatedAt: '2026-12-14T12:00:00.000Z' }]));
    jest.spyOn(SantaUser, 'find').mockReturnValueOnce(q([{ _id: a, name: 'Alice' }, { _id: b, name: 'Bob' }]));

    const res = await request(app).get('/api/admin/tasks').set('Cookie', adminCookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([
      {
        id: String(tId),
        description: 'Bring cookies',
        assignedById: String(a),
        assignedByName: 'Alice',
        assigneeId: String(b),
        assigneeName: 'Bob',
        createdAt: '2026-12-14T10:00:00.000Z',
        updatedAt: '2026-12-14T12:00:00.000Z',
      },
    ]);
  });

  test('ObjectId codes are random, not sequential', () => {
    const a = randomObjectId().toHexString();
    const b = randomObjectId().toHexString();
    expect(Types.ObjectId.isValid(a)).toBe(true);
    // Default ObjectIds from one process share bytes 4..8; random ones should not.
    expect(a.slice(8, 18)).not.toBe(b.slice(8, 18));
  });
});

describe('admin settings', () => {
  test('needs admin, validates, and saves showQuoteClue', async () => {
    expect((await request(app).get('/api/admin/settings')).status).toBe(401);
    const cookie = await login();
    jest.spyOn(Setting, 'findById').mockReturnValue(q(null));
    expect((await request(app).get('/api/admin/settings').set('Cookie', cookie)).body).toEqual({ showQuoteClue: false });
    const save = jest.spyOn(Setting, 'findByIdAndUpdate').mockReturnValue(q({ _id: 'app', showQuoteClue: true }));
    const put = (body) => request(app).put('/api/admin/settings').set('Origin', ORIGIN).set('Cookie', cookie).send(body);
    expect((await put({ showQuoteClue: 'yes' })).status).toBe(400);
    const res = await put({ showQuoteClue: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ showQuoteClue: true });
    expect(save.mock.calls[0][1]).toEqual({ $set: { showQuoteClue: true } });
  });
});
