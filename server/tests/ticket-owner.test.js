import assert from 'node:assert/strict';
import { once } from 'node:events';
import { after, before, beforeEach, mock, test } from 'node:test';
import cookieParser from 'cookie-parser';
import express from 'express';
import { OAuth2Client } from 'google-auth-library';
import mongoose from 'mongoose';

// Who may see and cancel a ticket, tested through the real routes. The settings are fake and two
// arrays stand in for the database, so the tests need no database, no keys and no internet.
Object.assign(process.env, { MONGODB_URI: 'mongodb://test', JWT_SECRET: 'test', GOOGLE_CLIENT_ID: 'test' });
const { errorHandler } = await import('../src/middleware/error.js');
const { Event } = await import('../src/models/Event.js');
const { Registration } = await import('../src/models/Registration.js');
const { User } = await import('../src/models/User.js');
const { default: routes } = await import('../src/routes/index.js');

const saved = new Map();

const matches = (doc, filter) =>
  Object.entries(filter).every(([key, want]) => {
    if (key === '$or') return want.some((option) => matches(doc, option));
    if (want?.$exists === false) return doc[key] === undefined;
    return String(doc[key]) === String(want);
  });

/** A query that already has its result, so .select(), .sort(), .populate() and .session() change nothing. */
const query = (result) =>
  Object.assign(Promise.resolve(result), Object.fromEntries(['select', 'sort', 'populate', 'session'].map((step) => [step, () => query(result)])));

for (const Model of [User, Registration]) {
  const find = (filter) => saved.get(Model).filter((doc) => matches(doc, filter));
  const save = async function save() {
    if (!saved.get(Model).includes(this)) saved.get(Model).push(this);
    return this;
  };
  mock.method(Model, 'find', (filter) => query(find(filter)));
  mock.method(Model, 'findOne', (filter) => query(find(filter)[0] ?? null));
  mock.method(Model, 'updateMany', async (filter, { $set }) => find(filter).forEach((doc) => doc.set($set)));
  mock.method(Model.prototype, 'save', save);
  mock.method(Model.prototype, '$save', save); // what Model.create() calls
  mock.method(Model.prototype, 'populate', async function populate() {
    return this;
  });
}
mock.method(Event, 'updateOne', async () => ({ modifiedCount: 1 }));
mock.method(mongoose, 'startSession', async () => ({ withTransaction: (work) => work(), endSession: async () => {} }));
// The fake Google token is just the address that Google has verified.
mock.method(OAuth2Client.prototype, 'verifyIdToken', async ({ idToken }) => ({
  getPayload: () => ({ sub: `google-${idToken}`, email: idToken, email_verified: true, name: 'Asha' }),
}));

const server = express().use(express.json(), cookieParser(), routes, errorHandler).listen(0);
before(() => server.listening || once(server, 'listening'));
after(() => server.close());
beforeEach(() => {
  saved.set(User, []);
  saved.set(Registration, []);
});

/** One person's browser: it sends back the session cookie it was given. */
function browser() {
  let cookie = '';
  const call = (method) => async (path, body) => {
    const headers = { 'Content-Type': 'application/json', cookie };
    const res = await fetch(`http://localhost:${server.address().port}${path}`, { method, headers, body: JSON.stringify(body) });
    cookie = res.headers.getSetCookie()[0]?.split(';')[0] ?? cookie;
    return { status: res.status, ...(await res.json()) };
  };
  const [get, post, patch] = ['GET', 'POST', 'PATCH'].map(call);
  return {
    signUp: (email) => post('/auth/signup', { name: 'Someone', email, password: 'password1' }),
    signIn: (email) => post('/auth/login', { email, password: 'password1' }),
    google: (email) => post('/auth/google', { credential: email }),
    myCodes: async () => (await get('/registrations/me')).items?.map((ticket) => ticket.ticketCode),
    open: async (code) => (await get(`/registrations/${code}`)).registration,
    cancel: (code, email) => patch(`/registrations/${code}/cancel`, { email }),
  };
}

const ASHA = 'asha.mishra@example.com';
let count = 0;
/** A ticket in Asha's name. `user` is the account that booked it, if somebody was signed in. */
async function ticketForAsha(user) {
  count += 1;
  const { ticketCode } = await Registration.create({
    ticketCode: `KX-TEST-${1000 + count}`,
    event: new mongoose.Types.ObjectId(),
    user,
    name: 'Asha',
    email: ASHA,
    phone: '+919876543210',
  });
  return ticketCode;
}
const friendId = new mongoose.Types.ObjectId();

test('signing up with someone else’s email gives no access to their tickets', async () => {
  const byFriend = await ticketForAsha(friendId);
  const signedOut = await ticketForAsha();
  const stranger = browser();

  for (const enter of [stranger.signUp, stranger.signIn]) {
    assert.equal((await enter(ASHA)).user.emailVerified, false);
    assert.deepEqual(await stranger.myCodes(), []);
    for (const code of [byFriend, signedOut]) {
      assert.equal((await stranger.cancel(code)).status, 403);
      assert.equal((await stranger.open(code)).phone, '+919 ••••• 210');
    }
  }
});

test('Google sign-in shows the tickets booked for that address before', async () => {
  const codes = [await ticketForAsha(friendId), await ticketForAsha()];
  const asha = browser();
  assert.equal((await asha.google(ASHA)).user.emailVerified, true);
  assert.deepEqual(await asha.myCodes(), codes);
  assert.equal((await asha.open(codes[0])).phone, '+919876543210');
  assert.equal((await asha.cancel(codes[0])).status, 200);
});

test('a password account keeps the tickets it booked while signed in', async () => {
  const booker = browser();
  const { user } = await booker.signUp('booker@example.com');
  const code = await ticketForAsha(user.id);
  assert.deepEqual(await booker.myCodes(), [code]);
  assert.equal((await booker.cancel(code)).status, 200);
});

test('the ticket code and its email are enough to cancel', async () => {
  const code = await ticketForAsha(friendId);
  assert.equal((await browser().cancel(code, 'wrong@example.com')).status, 403);
  assert.equal((await browser().cancel(code, ASHA)).status, 200);
});

test('a stranger is locked out once the owner of the address signs in with Google', async () => {
  const code = await ticketForAsha(friendId);
  const [stranger, asha, ashasPhone] = [browser(), browser(), browser()];
  const account = (await stranger.signUp(ASHA)).user.id;

  assert.equal((await asha.google(ASHA)).user.id, account);
  assert.equal(await stranger.myCodes(), undefined); // the old session is over
  assert.equal((await stranger.signIn(ASHA)).status, 401); // and so is the password

  await ashasPhone.google(ASHA);
  assert.deepEqual(await asha.myCodes(), [code]); // a second sign-in with Google ends nothing
  assert.deepEqual(await ashasPhone.myCodes(), [code]);
});
