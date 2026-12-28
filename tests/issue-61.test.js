import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { migrate, openDatabase } from '../src/database.js';
import { createUser, deleteRunEvent, deleteUser, proposeRunEvent, setRunEventStatus, setVote } from '../src/domain.js';
import { readLineConfig } from '../src/line-client.js';
import { getLineUserId, removeLineLink, saveLineLink } from '../src/line-link.js';
import { buildReminderMessage, createReminderWorker } from '../src/line-reminders.js';
import { addRoomMember, createRoom } from '../src/room-storage.js';
import { createServer } from '../src/server.js';

const ORIGIN = 'https://run.example.test';
const LINE_ENV = {
  LINE_LOGIN_CHANNEL_ID: 'login-id',
  LINE_LOGIN_CHANNEL_SECRET: 'login-secret',
  LINE_CHANNEL_ACCESS_TOKEN: 'push-token',
  PUBLIC_ORIGIN: ORIGIN,
};
const ENV = { ADMIN_NAME: 'admin', ADMIN_PIN: '4826', PIN_PEPPER: 'synthetic-pepper' };
const EVENT_DATE = '2026-12-30';
const lineId = (number) => `U${String(number).padStart(32, '0')}`;
const bangkok = (value) => new Date(`${value}+07:00`);

async function withReminders(callback) {
  const directory = await mkdtemp(join(tmpdir(), 'run-together-issue-61-'));
  const database = migrate(openDatabase(join(directory, 'test.sqlite')));
  const state = { time: bangkok('2026-12-28T12:00:00'), pushes: [], replies: [], logs: [] };
  const now = () => state.time;
  const log = { log: (line) => state.logs.push(line), error: (line) => state.logs.push(line) };
  const line = {
    publicOrigin: ORIGIN,
    async push(message) {
      state.pushes.push(message);
      const reply = state.replies.length ? state.replies.shift() : 200;
      return typeof reply === 'function' ? reply() : reply;
    },
  };
  const newWorker = () => createReminderWorker({ database, line, now, log });
  const addUser = (name) => Number(createUser(database, {
    name, pinSalt: Buffer.from('salt'), pinHash: Buffer.from('hash'), role: 'user', now,
  }).id);
  const owner = addUser('Owner');
  const vote = (roomId, userId, date, selected = true) => {
    addRoomMember(database, { roomId, userId, now });
    setVote(database, { roomId, userId, voteDate: date, body: { selected }, now });
  };
  const changeStatus = (roomId, status, date = EVENT_DATE) => {
    const event = database.prepare('SELECT id, revision FROM run_events WHERE room_id = ? AND event_date = ?').get(roomId, date);
    return setRunEventStatus(database, {
      roomId, adminUserId: owner, eventDate: date, eventId: event.id, revision: event.revision,
      status, requestId: randomUUID(), now,
    });
  };
  const addRun = ({ time = '06:00', venue = 'Lumpini Park', title = 'Morning Run' } = {}) => {
    const { id } = createRoom(database, { creatorUserId: owner, title, venue, time, now });
    vote(id, owner, EVENT_DATE);
    proposeRunEvent(database, { roomId: id, userId: owner, eventDate: EVENT_DATE, requestId: randomUUID(), now });
    changeStatus(id, 'scheduled');
    return id;
  };
  const link = (userId, number = userId) => saveLineLink(database, { userId, lineUserId: lineId(number), now });
  const run = async (at, worker = newWorker()) => {
    if (at) state.time = bangkok(at);
    const before = state.pushes.length;
    await worker.runOnce();
    return state.pushes.slice(before).map(({ lineUserId }) => lineUserId);
  };
  try {
    await callback({ database, state, now, newWorker, addUser, owner, vote, changeStatus, addRun, link, run });
  } finally {
    database.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test('Issue 61 sends at 09:00 Bangkok the day before, once per person', async () => {
  await withReminders(async ({ state, addUser, owner, vote, addRun, link, run }) => {
    const roomId = addRun();
    const other = addUser('Bea');
    vote(roomId, other, '2026-12-31');
    link(owner);
    link(other);
    assert.deepEqual(await run('2026-12-28T23:59:00'), []);
    assert.deepEqual(await run('2026-12-29T00:00:00'), []);
    assert.deepEqual(await run('2026-12-29T08:59:59'), []);
    assert.deepEqual(await run('2026-12-29T09:00:00'), [lineId(owner), lineId(other)]);
    assert.deepEqual(await run('2026-12-29T09:01:00'), []);
    assert.deepEqual(await run('2026-12-30T05:00:00'), []);
    assert.doesNotMatch(state.pushes[1].text, /Bea/, 'a recipient without a vote for the day is not listed as a voter');
    assert.equal(new Set(state.pushes.map(({ retryKey }) => retryKey)).size, 2);
  });
});

test('Issue 61 selects only linked users with a current vote in the room', async () => {
  await withReminders(async ({ database, state, addUser, vote, addRun, link, run }) => {
    const roomId = addRun();
    const otherRoomId = addRun({ title: 'Other', time: '' });
    const [past, removed, unlinked, deleted, otherRoom, neverLinked, late] =
      ['Past', 'Removed', 'Unlinked', 'Deleted', 'Elsewhere', 'Never', 'Late'].map(addUser);
    vote(roomId, past, '2026-12-28');
    vote(roomId, removed, EVENT_DATE);
    vote(roomId, removed, EVENT_DATE, false);
    for (const user of [unlinked, deleted, neverLinked]) vote(roomId, user, EVENT_DATE);
    vote(otherRoomId, otherRoom, EVENT_DATE);
    for (const user of [past, removed, unlinked, deleted, otherRoom, late]) link(user);
    removeLineLink(database, unlinked);
    deleteUser(database, deleted);
    assert.deepEqual(await run('2026-12-29T09:00:00'), [lineId(otherRoom)]);
    assert.match(state.pushes[0].text, /: Other\n/);
    vote(roomId, late, EVENT_DATE);
    assert.deepEqual(await run('2026-12-29T20:00:00'), [lineId(late)], 'someone who qualifies later still gets it');
  });
});

test('Issue 61 late reminders stop when the run starts, or at midnight without a room time', async () => {
  await withReminders(async ({ state, owner, addRun, link, run }) => {
    addRun({ time: '06:00', title: 'Timed' });
    addRun({ time: '', title: 'Untimed' });
    link(owner);
    await run('2026-12-30T05:59:00');
    assert.equal(state.pushes.length, 1);
    assert.match(state.pushes[0].text, /^Run today: Wed, 30 Dec\nRoom \d+: Timed\n/);
  });
  await withReminders(async ({ owner, addRun, link, run }) => {
    addRun({ time: '06:00' });
    addRun({ time: '' });
    link(owner);
    assert.deepEqual(await run('2026-12-30T06:00:00'), []);
  });
  await withReminders(async ({ owner, addRun, link, run }) => {
    addRun({ time: '' });
    link(owner);
    assert.deepEqual(await run('2026-12-29T23:59:00'), [lineId(owner)]);
  });
});

test('Issue 61 follows event reverts, deletes and re-scheduling', async () => {
  await withReminders(async ({ database, state, now, owner, addRun, changeStatus, link, run }) => {
    const roomId = addRun();
    link(owner);
    changeStatus(roomId, 'proposed');
    assert.deepEqual(await run('2026-12-29T09:00:00'), []);
    changeStatus(roomId, 'scheduled');
    assert.equal((await run()).length, 1);
    state.time = bangkok('2026-12-29T10:00:00');
    changeStatus(roomId, 'proposed');
    changeStatus(roomId, 'scheduled');
    assert.equal((await run()).length, 1, 'a new scheduled occurrence gets its own reminder');

    const deletedRoom = addRun({ title: 'Deleted' });
    const event = database.prepare('SELECT id, revision FROM run_events WHERE room_id = ?').get(deletedRoom);
    deleteRunEvent(database, {
      roomId: deletedRoom, adminUserId: owner, eventDate: EVENT_DATE, eventId: event.id,
      revision: event.revision, requestId: randomUUID(), now,
    });
    assert.deepEqual(await run(), []);
  });
});

test('Issue 61 retries with the same key and stops on success, 409 or the attempt limit', async () => {
  for (const [reply, finalStatus] of [[200, 'sent'], [409, 'sent']]) {
    await withReminders(async ({ database, state, owner, addRun, link, run }) => {
      addRun();
      link(owner);
      state.replies = [null, reply];
      assert.equal((await run('2026-12-29T09:00:00')).length, 1);
      assert.equal((await run('2026-12-29T09:00:59')).length, 0, 'waits for the backoff');
      assert.equal((await run('2026-12-29T09:01:00')).length, 1);
      assert.equal(state.pushes[0].retryKey, state.pushes[1].retryKey);
      assert.deepEqual(database.prepare('SELECT status, attempts FROM line_reminders').all(), [{ status: finalStatus, attempts: 2 }]);
      assert.equal((await run('2026-12-29T20:00:00')).length, 0);
    });
  }
  await withReminders(async ({ database, state, owner, addRun, link, run }) => {
    addRun({ time: '23:00' });
    link(owner);
    state.replies = [401, 403, 429, 500, null, 503];
    for (const at of ['09:00', '09:01', '09:06', '09:21', '10:21', '13:21']) {
      assert.equal((await run(`2026-12-29T${at}:00`)).length, 1, at);
    }
    assert.equal(database.prepare('SELECT status FROM line_reminders').pluck().get(), 'failed');
    assert.equal((await run('2026-12-29T23:00:00')).length, 0);
  });
});

test('Issue 61 a bad request skips one person, and an outage pauses the run', async () => {
  await withReminders(async ({ state, addUser, owner, vote, addRun, link, run }) => {
    const roomId = addRun();
    const other = addUser('Bea');
    vote(roomId, other, EVENT_DATE);
    link(owner);
    link(other);
    state.replies = [400, 503];
    assert.deepEqual(await run('2026-12-29T09:00:00'), [lineId(owner), lineId(other)]);
    assert.deepEqual(await run('2026-12-29T09:01:00'), [lineId(other)]);
    for (const entry of state.logs) assert.doesNotMatch(entry, /U0{5}|Bea|Morning|Lumpini/);
  });
  await withReminders(async ({ state, addUser, owner, vote, addRun, link, run }) => {
    const roomId = addRun();
    const other = addUser('Bea');
    vote(roomId, other, EVENT_DATE);
    link(owner);
    link(other);
    state.replies = [503];
    assert.deepEqual(await run('2026-12-29T09:00:00'), [lineId(owner)]);
  });
});

test('Issue 61 a crash mid-send resumes with the same key, but never after LINE forgets it', async () => {
  await withReminders(async ({ state, owner, addRun, link, run, newWorker }) => {
    addRun({ time: '23:00' });
    link(owner);
    state.time = bangkok('2026-12-29T09:00:00');
    state.replies = [() => { throw new Error('crash'); }];
    await assert.rejects(newWorker().runOnce(), /crash/);
    assert.equal((await run('2026-12-30T08:00:00')).length, 0, 'the 23-hour limit has passed');
    assert.equal((await run('2026-12-30T07:59:00')).length, 1);
    assert.equal(state.pushes[0].retryKey, state.pushes[1].retryKey);
  });
});

test('Issue 61 overlapping runs share one send, and stop waits for it', async () => {
  await withReminders(async ({ state, addUser, owner, vote, addRun, link, newWorker }) => {
    const roomId = addRun();
    const other = addUser('Bea');
    vote(roomId, other, EVENT_DATE);
    link(owner);
    link(other);
    state.time = bangkok('2026-12-29T09:00:00');
    let release;
    state.replies = [() => new Promise((resolve) => { release = () => resolve(200); })];
    const worker = newWorker();
    const first = worker.runOnce();
    assert.equal(worker.runOnce(), first);
    let stopped = false;
    const stopping = worker.stop().then(() => { stopped = true; });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopped, false);
    release();
    await stopping;
    assert.equal(state.pushes.length, 1, 'nothing new is sent after stop');
  });
});

test('Issue 61 message is five plain lines and opens the event', () => {
  const roomId = randomUUID();
  const base = {
    eventDate: EVENT_DATE, today: '2026-12-29', roomId, displayNumber: 3, title: 'Morning\nRun',
    venue: 'Lumpini\u202e Park', time: '06:00', voterNames: ['Bea', 'C\r\ny'], publicOrigin: ORIGIN,
  };
  assert.equal(buildReminderMessage(base), [
    'Run tomorrow: Wed, 30 Dec',
    'Room 3: Morning Run',
    'Venue: Lumpini  Park | Time: 6:00AM',
    'Voters for this event: Bea, C y',
    `Open Run Together: ${ORIGIN}/?returnTo=%2Fvote%2F${roomId}%3Fdate%3D2026-12-30&openExternalBrowser=1`,
  ].join('\n'));
  const empty = buildReminderMessage({ ...base, venue: '', time: '', voterNames: [] });
  assert.match(empty, /\nVenue: Not set \| Time: Not set\nVoters for this event: None\n/);
  const names = Array.from({ length: 32 }, (_, index) => `N${index}`);
  assert.match(buildReminderMessage({ ...base, voterNames: names }), /N29, \+2 more\n/);
});

test('Issue 61 stays off until every LINE setting is present and the origin is safe', () => {
  assert.equal(readLineConfig({}), null);
  for (const name of Object.keys(LINE_ENV)) assert.equal(readLineConfig({ ...LINE_ENV, [name]: ' ' }), null, name);
  assert.equal(readLineConfig({ ...LINE_ENV, PUBLIC_ORIGIN: `${ORIGIN}/path/` }).publicOrigin, ORIGIN);
  assert.throws(() => readLineConfig({ ...LINE_ENV, PUBLIC_ORIGIN: 'http://run.example.test' }), /https/);
  assert.throws(() => readLineConfig({ ...LINE_ENV, PUBLIC_ORIGIN: 'run' }), /valid URL/);
});

async function withServer(callback, { lineEnv = LINE_ENV } = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'run-together-issue-61-'));
  const state = { time: new Date('2026-12-28T05:00:00Z'), calls: [], sub: lineId(1), tokenStatus: 200, profileStatus: 200 };
  const lineFetch = async (url, options = {}) => {
    const path = new URL(url).pathname;
    state.calls.push({ path, body: options.body?.toString(), authorization: options.headers?.authorization });
    if (path === '/oauth2/v2.1/token') return Response.json({ id_token: 'id-token' }, { status: state.tokenStatus });
    if (path === '/oauth2/v2.1/verify') return Response.json({ sub: state.sub });
    return Response.json({}, { status: state.profileStatus });
  };
  const server = createServer({
    databasePath: join(directory, 'test.sqlite'), env: { ...ENV, ...lineEnv }, now: () => state.time, lineFetch,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const register = async (name) => {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { origin: baseUrl, 'content-type': 'application/json' },
      body: JSON.stringify({ name, pin: '0042', pinConfirmation: '0042' }),
    });
    assert.equal(response.status, 201);
    const cookie = response.headers.get('set-cookie').split(';', 1)[0];
    const { csrfToken } = await (await fetch(`${baseUrl}/api/session`, { headers: { cookie } })).json();
    const id = server.database.prepare('SELECT id FROM users WHERE name = ?').pluck().get(name);
    const request = (path, { method = 'GET', csrf = csrfToken } = {}) => fetch(`${baseUrl}${path}`, {
      method, redirect: 'manual', headers: { cookie, ...(csrf && method !== 'GET' ? { 'x-csrf-token': csrf } : {}) },
    });
    const start = async () => new URL((await (await request('/api/line/connect', { method: 'POST' })).json()).url);
    const callback_ = (query) => request(`/line/callback?${new URLSearchParams(query)}`);
    const linked = () => getLineUserId(server.database, id);
    return { id, cookie, request, start, callback: callback_, linked };
  };
  try {
    await callback({ baseUrl, server, state, register });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    server.database.close();
    await rm(directory, { recursive: true, force: true });
  }
}

test('Issue 61 links and unlinks through LINE Login without exposing the LINE user ID', async () => {
  await withServer(async ({ state, register }) => {
    const user = await register('Bea');
    assert.deepEqual(await (await user.request('/api/line/status')).json(), { configured: true, linked: false, reachable: null });
    const url = await user.start();
    assert.equal(url.origin + url.pathname, 'https://access.line.me/oauth2/v2.1/authorize');
    const { state: loginState, ...parameters } = Object.fromEntries(url.searchParams);
    assert.deepEqual(parameters, {
      response_type: 'code', client_id: 'login-id', redirect_uri: `${ORIGIN}/line/callback`, scope: 'openid', bot_prompt: 'aggressive',
    });
    const response = await user.callback({ code: 'code-1', state: loginState });
    assert.equal(response.headers.get('location'), '/line');
    assert.equal(user.linked(), lineId(1));
    assert.equal(new URLSearchParams(state.calls[0].body).get('client_secret'), 'login-secret');

    const statusText = await (await user.request('/api/line/status')).text();
    assert.deepEqual(JSON.parse(statusText), { configured: true, linked: true, reachable: true });
    state.profileStatus = 404;
    assert.equal((await (await user.request('/api/line/status')).json()).reachable, false);
    state.profileStatus = 500;
    assert.equal((await (await user.request('/api/line/status')).json()).reachable, null);

    const page = await (await user.request('/line')).text();
    assert.match(page, /<h1>LINE reminders<\/h1>/);
    assert.doesNotMatch(page + statusText, /U0{31}1/);

    assert.equal((await user.request('/api/line/link', { method: 'DELETE', csrf: '' })).status, 403);
    assert.equal(user.linked(), lineId(1));
    assert.equal((await user.request('/api/line/link', { method: 'DELETE' })).status, 204);
    assert.equal(user.linked(), null);
  });
});

test('Issue 61 rejects forged, expired, foreign and incomplete callbacks', async () => {
  await withServer(async ({ baseUrl, state, register }) => {
    const user = await register('Bea');
    const attacker = await register('Mallory');
    const own = (await user.start()).searchParams.get('state');
    const foreign = (await attacker.start()).searchParams.get('state');
    const failed = '/line?result=failed';
    for (const query of [
      { code: 'c' }, { state: own }, { code: 'c', state: 'x' }, { code: 'c', state: foreign },
      { code: 'c', state: `${own.slice(0, -2)}AA` }, { code: 'c', state: `9${own}` },
    ]) {
      assert.equal((await user.callback(query)).headers.get('location'), failed, JSON.stringify(query));
    }
    assert.equal((await user.callback({ error: 'ACCESS_DENIED', state: own })).headers.get('location'), '/line?result=cancelled');
    state.time = new Date(state.time.getTime() + 10 * 60_000 + 1);
    assert.equal((await user.callback({ code: 'c', state: own })).headers.get('location'), failed);
    assert.equal(state.calls.length, 0, 'LINE is never called for a rejected callback');

    const signedOut = await fetch(`${baseUrl}/line/callback?code=c&state=${own}`);
    assert.equal(signedOut.status, 401);
    assert.match(await signedOut.text(), /browser you normally use/);
    assert.equal((await user.request('/api/line/connect', { method: 'POST', csrf: '' })).status, 403);

    const originalError = console.error;
    const errors = [];
    console.error = (...values) => errors.push(values.join(' '));
    try {
      state.tokenStatus = 400;
      const fresh = (await user.start()).searchParams.get('state');
      assert.equal((await user.callback({ code: 'secret-code', state: fresh })).headers.get('location'), failed);
      state.tokenStatus = 200;
      state.sub = 'not-a-line-id';
      assert.equal((await user.callback({ code: 'secret-code', state: fresh })).headers.get('location'), failed);
    } finally {
      console.error = originalError;
    }
    assert.deepEqual(errors, ['LINE token exchange failed (400)', 'LINE ID token verification failed (no response)']);
    assert.equal(user.linked(), null);
  });
});

test('Issue 61 moves a LINE account to the user who linked it last', async () => {
  await withServer(async ({ state, register }) => {
    const first = await register('Bea');
    const second = await register('Cy');
    for (const user of [first, second]) await user.callback({ code: 'c', state: (await user.start()).searchParams.get('state') });
    assert.equal(first.linked(), null);
    assert.equal(second.linked(), lineId(1));
    state.sub = lineId(2);
    await second.callback({ code: 'c', state: (await second.start()).searchParams.get('state') });
    assert.equal(second.linked(), lineId(2));
  });
});

test('Issue 61 is visibly off without LINE settings', async () => {
  await withServer(async ({ server, register }) => {
    assert.equal(server.reminderWorker, null);
    const user = await register('Bea');
    assert.equal((await (await user.request('/api/line/status')).json()).configured, false);
    assert.equal((await user.request('/api/line/connect', { method: 'POST' })).status, 503);
    assert.equal((await user.request('/line')).status, 200);
  }, { lineEnv: {} });
});

test('Issue 61 message links open the room directly or after sign-in, and only rooms', async () => {
  await withServer(async ({ baseUrl, server, register }) => {
    const user = await register('Bea');
    const outsider = await register('Cy');
    const room = createRoom(server.database, { creatorUserId: user.id, title: 'Morning Run' });
    const target = `/vote/${room.id}?date=${EVENT_DATE}`;
    const link = `/?${new URLSearchParams({ returnTo: target, openExternalBrowser: '1' })}`;
    assert.equal((await user.request(link)).headers.get('location'), target);
    assert.equal((await outsider.request(link)).headers.get('location'), '/rooms');
    const login = await (await fetch(`${baseUrl}${link}`)).text();
    assert.ok(login.includes(`location.href = '/?returnTo=${encodeURIComponent(target)}'`));
    for (const bad of ['https://evil.test', '//evil.test', `${target}'-alert(1)-'`, '/admin', `/vote/${room.id}/../../admin`]) {
      const path = `/?${new URLSearchParams({ returnTo: bad })}`;
      assert.equal((await user.request(path)).headers.get('location'), '/rooms', bad);
      assert.match(await (await fetch(`${baseUrl}${path}`)).text(), /location\.href = '\/rooms'/, bad);
    }
  });
});
