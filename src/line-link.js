import { createHmac, timingSafeEqual } from 'node:crypto';

const STATE_LIFETIME_MS = 10 * 60 * 1000;

function signState(session, issuedAt) {
  return createHmac('sha256', session.csrf_secret).update(`line-link:${issuedAt}`).digest('base64url');
}

export function createLinkState(session, now) {
  const issuedAt = now().getTime();
  return `${issuedAt}.${signState(session, issuedAt)}`;
}

// The key is the session's own secret, so a state only works in the session that started linking.
export function isValidLinkState(session, state, now) {
  const match = typeof state === 'string' ? /^(\d{1,16})\.([\w-]{43})$/.exec(state) : null;
  if (!match) return false;
  const age = now().getTime() - Number(match[1]);
  if (age < 0 || age > STATE_LIFETIME_MS) return false;
  return timingSafeEqual(Buffer.from(match[2]), Buffer.from(signState(session, match[1])));
}

export function getLineUserId(database, userId) {
  return database.prepare('SELECT line_user_id FROM line_links WHERE user_id = ?').get(userId)?.line_user_id ?? null;
}

// The newest link wins: whoever completed LINE Login just proved that they own the LINE account.
export function saveLineLink(database, { userId, lineUserId, now }) {
  database.transaction(() => {
    database.prepare('DELETE FROM line_links WHERE user_id = ? OR line_user_id = ?').run(userId, lineUserId);
    database.prepare('INSERT INTO line_links (user_id, line_user_id, linked_at) VALUES (?, ?, ?)')
      .run(userId, lineUserId, now().toISOString());
  }).immediate();
}

export function removeLineLink(database, userId) {
  database.prepare('DELETE FROM line_links WHERE user_id = ?').run(userId);
}
