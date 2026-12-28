const LOGIN_AUTHORIZE_URL = 'https://access.line.me/oauth2/v2.1/authorize';
const API_ORIGIN = 'https://api.line.me';
const REQUEST_TIMEOUT_MS = 10_000;
const LINE_USER_ID = /^U[0-9a-f]{32}$/;

export function readLineConfig(env) {
  const read = (name) => String(env[name] ?? '').trim();
  const config = {
    loginChannelId: read('LINE_LOGIN_CHANNEL_ID'),
    loginChannelSecret: read('LINE_LOGIN_CHANNEL_SECRET'),
    channelAccessToken: read('LINE_CHANNEL_ACCESS_TOKEN'),
    publicOrigin: read('PUBLIC_ORIGIN'),
  };
  if (Object.values(config).some((value) => !value)) return null;
  let url;
  try {
    url = new URL(config.publicOrigin);
  } catch {
    throw new Error('PUBLIC_ORIGIN must be a valid URL origin');
  }
  if (url.protocol !== 'https:' && url.hostname !== 'localhost' && url.hostname !== '127.0.0.1') {
    throw new Error('PUBLIC_ORIGIN must use https');
  }
  return { ...config, publicOrigin: url.origin };
}

// Errors carry only the step and HTTP status: LINE responses can hold tokens and user IDs.
export class LineRequestError extends Error {
  constructor(step, status = null) {
    super(`LINE ${step} failed (${status ?? 'no response'})`);
    this.step = step;
    this.status = status;
  }
}

export function createLineClient({ env = process.env, fetch: request = globalThis.fetch } = {}) {
  const config = readLineConfig(env);
  if (!config) return null;
  const redirectUri = `${config.publicOrigin}/line/callback`;

  async function call(step, path, options) {
    try {
      return await request(`${API_ORIGIN}${path}`, { ...options, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
    } catch {
      throw new LineRequestError(step);
    }
  }

  async function postForm(step, path, fields) {
    const response = await call(step, path, { method: 'POST', body: new URLSearchParams(fields) });
    if (!response.ok) throw new LineRequestError(step, response.status);
    try {
      return await response.json();
    } catch {
      throw new LineRequestError(step, response.status);
    }
  }

  return {
    publicOrigin: config.publicOrigin,

    loginUrl(state) {
      return `${LOGIN_AUTHORIZE_URL}?${new URLSearchParams({
        response_type: 'code',
        client_id: config.loginChannelId,
        redirect_uri: redirectUri,
        state,
        scope: 'openid',
        bot_prompt: 'aggressive',
      })}`;
    },

    async userIdFromCode(code) {
      const token = await postForm('token exchange', '/oauth2/v2.1/token', {
        grant_type: 'authorization_code',
        code,
        redirect_uri: redirectUri,
        client_id: config.loginChannelId,
        client_secret: config.loginChannelSecret,
      });
      const claims = await postForm('ID token verification', '/oauth2/v2.1/verify', {
        id_token: String(token?.id_token ?? ''),
        client_id: config.loginChannelId,
      });
      if (!LINE_USER_ID.test(claims?.sub)) throw new LineRequestError('ID token verification');
      return claims.sub;
    },

    // true: a reminder can arrive. false: blocked or not a friend. null: LINE did not answer clearly.
    async isReachable(lineUserId) {
      try {
        const response = await call('profile check', `/v2/bot/profile/${encodeURIComponent(lineUserId)}`, {
          headers: { authorization: `Bearer ${config.channelAccessToken}` },
        });
        if (response.ok) return true;
        return response.status === 404 ? false : null;
      } catch {
        return null;
      }
    },

    // Resolves to the HTTP status, or null when LINE did not respond.
    async push({ lineUserId, text, retryKey }) {
      try {
        const response = await call('push', '/v2/bot/message/push', {
          method: 'POST',
          headers: {
            authorization: `Bearer ${config.channelAccessToken}`,
            'content-type': 'application/json',
            'x-line-retry-key': retryKey,
          },
          body: JSON.stringify({ to: lineUserId, messages: [{ type: 'text', text }] }),
        });
        return response.status;
      } catch {
        return null;
      }
    },
  };
}
