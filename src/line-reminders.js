import { randomUUID } from 'node:crypto';
import { addDays, getBangkokDate } from './calendar.js';
import { formatBangkokRoomTime, formatDateTime } from './date-time.js';
import { formatRunEventDate } from './run-events.js';

const MINUTE_MS = 60_000;
const RETRY_DELAYS_MINUTES = [1, 5, 15, 60, 180];
const MAX_ATTEMPTS = RETRY_DELAYS_MINUTES.length + 1;
// LINE remembers a retry key for 24 hours. Retrying later could deliver the same reminder twice.
const RETRY_WINDOW_MS = 23 * 60 * MINUTE_MS;
const MAX_LISTED_VOTERS = 30;

const NEXT_REMINDER = `
  SELECT e.id AS eventId, e.scheduled_at AS scheduledAt, e.event_date AS eventDate,
    r.id AS roomId, r.display_number AS displayNumber, r.title, r.venue, r.time,
    l.user_id AS userId, l.line_user_id AS lineUserId, d.retry_key AS retryKey, d.attempts
  FROM run_events AS e
  JOIN rooms AS r ON r.id = e.room_id
  JOIN line_links AS l
  LEFT JOIN line_reminders AS d ON d.event_id = e.id
    AND d.scheduled_at = e.scheduled_at AND d.user_id = l.user_id
  WHERE e.status = 'scheduled'
    AND ((e.event_date = @tomorrow AND @time >= '09:00')
      OR (e.event_date = @today AND r.time <> '' AND r.time > @time))
    AND EXISTS (SELECT 1 FROM votes AS v
      WHERE v.room_id = e.room_id AND v.user_id = l.user_id AND v.vote_date >= @today)
    AND (d.status IS NULL OR (d.status = 'pending' AND d.attempts < @maxAttempts
      AND d.next_attempt_at <= @now AND d.first_attempt_at > @retryFloor))
  ORDER BY e.event_date, e.id, l.user_id
  LIMIT 1
`;

function plainText(value) {
  return String(value).replace(/[\p{Cc}\u2028\u2029\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim();
}

export function buildReminderMessage({ eventDate, today, roomId, displayNumber, title, venue, time, voterNames, publicOrigin }) {
  const listed = voterNames.slice(0, MAX_LISTED_VOTERS).map(plainText).join(', ');
  const hidden = voterNames.length - MAX_LISTED_VOTERS;
  const voters = hidden > 0 ? `${listed}, +${hidden} more` : listed;
  const query = new URLSearchParams({ returnTo: `/vote/${roomId}?date=${eventDate}`, openExternalBrowser: '1' });
  return [
    `Run ${eventDate === today ? 'today' : 'tomorrow'}: ${formatRunEventDate(eventDate)}`,
    `Room ${displayNumber}: ${plainText(title)}`,
    `Venue: ${plainText(venue) || 'Not set'} | Time: ${formatBangkokRoomTime(time) || 'Not set'}`,
    `Voters for this event: ${voters || 'None'}`,
    `Open Run Together: ${publicOrigin}/?${query}`,
  ].join('\n');
}

export function createReminderWorker({ database, line, now = () => new Date(), log = console }) {
  const findNext = database.prepare(NEXT_REMINDER);
  const findVoters = database.prepare(`
    SELECT users.name FROM votes JOIN users ON users.id = votes.user_id
    WHERE votes.room_id = ? AND votes.vote_date = ?
    ORDER BY users.name_key, users.name, users.id
  `).pluck();
  const saveAttempt = database.prepare(`
    INSERT INTO line_reminders
      (event_id, scheduled_at, user_id, retry_key, attempts, first_attempt_at, next_attempt_at)
    VALUES (@eventId, @scheduledAt, @userId, @retryKey, @attempts, @now, @nextAttemptAt)
    ON CONFLICT (event_id, scheduled_at, user_id)
      DO UPDATE SET attempts = excluded.attempts, next_attempt_at = excluded.next_attempt_at
  `);
  const saveStatus = database.prepare(`
    UPDATE line_reminders SET status = @status
    WHERE event_id = @eventId AND scheduled_at = @scheduledAt AND user_id = @userId
  `);

  // Saves the attempt before LINE is called, so a crash mid-send is retried with the same key.
  const claimNext = database.transaction(() => {
    const instant = new Date(now());
    const today = getBangkokDate(() => instant);
    const reminder = findNext.get({
      today,
      tomorrow: addDays(today, 1),
      time: formatDateTime(instant).slice(11, 16),
      now: instant.toISOString(),
      retryFloor: new Date(instant.getTime() - RETRY_WINDOW_MS).toISOString(),
      maxAttempts: MAX_ATTEMPTS,
    });
    if (!reminder) return null;
    const attempts = (reminder.attempts ?? 0) + 1;
    const delay = RETRY_DELAYS_MINUTES[Math.min(attempts, RETRY_DELAYS_MINUTES.length) - 1];
    const key = { eventId: reminder.eventId, scheduledAt: reminder.scheduledAt, userId: reminder.userId };
    const retryKey = reminder.retryKey ?? randomUUID();
    saveAttempt.run({
      ...key,
      retryKey,
      attempts,
      now: instant.toISOString(),
      nextAttemptAt: new Date(instant.getTime() + delay * MINUTE_MS).toISOString(),
    });
    const voterNames = findVoters.all(reminder.roomId, reminder.eventDate);
    return {
      key,
      attempts,
      push: {
        lineUserId: reminder.lineUserId,
        retryKey,
        text: buildReminderMessage({ ...reminder, today, voterNames, publicOrigin: line.publicOrigin }),
      },
    };
  });

  let stopped = false;
  let running = null;
  let timer = null;

  async function sendDue() {
    let sent = 0;
    let failed = 0;
    while (!stopped) {
      const reminder = claimNext.immediate();
      if (!reminder) break;
      const status = await line.push(reminder.push);
      const accepted = status === 409 || (status >= 200 && status < 300);
      const permanent = status === 400 || (!accepted && reminder.attempts >= MAX_ATTEMPTS);
      if (accepted) {
        saveStatus.run({ ...reminder.key, status: 'sent' });
        sent += 1;
        continue;
      }
      log.error(`LINE reminder for event ${reminder.key.eventId} failed: ${status ?? 'no response'}, attempt ${reminder.attempts}`);
      if (permanent) {
        saveStatus.run({ ...reminder.key, status: 'failed' });
        failed += 1;
      }
      // Anything except a bad request points at LINE or our credentials, so let the next run try again.
      if (status !== 400) break;
    }
    if (sent || failed) log.log(`LINE reminders: ${sent} sent, ${failed} failed`);
    return { sent, failed };
  }

  function runOnce() {
    running ??= sendDue().finally(() => { running = null; });
    return running;
  }

  function tick() {
    runOnce().catch((error) => log.error(`LINE reminder run failed: ${error.code ?? error.name}`));
  }

  return {
    runOnce,
    start() {
      if (timer || stopped) return;
      timer = setInterval(tick, MINUTE_MS);
      timer.unref();
      tick();
    },
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running?.catch(() => {});
    },
  };
}
