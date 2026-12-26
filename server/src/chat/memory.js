import { pool } from '../config/postgres.js';
import { HttpError } from '../utils/helpers.js';

/** Conversation memory, one thread per chat. */

const TURNS_TO_REMEMBER = 10;

/** Opens the user's thread, or starts a new one when there is no id yet. */
export async function openThread(threadId, userId) {
  const { rows } = threadId
    ? await pool.query('SELECT id, pending_action FROM chat_threads WHERE id = $1 AND user_id = $2', [threadId, userId])
    : await pool.query('INSERT INTO chat_threads (user_id) VALUES ($1) RETURNING id, pending_action', [userId]);
  if (!rows.length) throw new HttpError(404, 'This conversation no longer exists');
  return rows[0];
}

/**
 * The last few turns, oldest first, ready to send to the model.
 * A row holds a whole turn, so a tool call is never separated from its result.
 */
export async function loadMemory(threadId) {
  const { rows } = await pool.query('SELECT messages FROM chat_turns WHERE thread_id = $1 ORDER BY id DESC LIMIT $2', [
    threadId,
    TURNS_TO_REMEMBER,
  ]);
  return rows.reverse().flatMap((row) => row.messages);
}

// Postgres refuses NUL characters and broken Unicode.
const clean = (text) => text.replaceAll('\0', '').toWellFormed();
const toJson = (value) => JSON.stringify(value, (_key, v) => (typeof v === 'string' ? clean(v) : v));

export async function saveTurn(threadId, { question, reply, messages, route, model, pendingAction }) {
  await pool.query(
    'INSERT INTO chat_turns (thread_id, question, reply, messages, route, model) VALUES ($1, $2, $3, $4, $5, $6)',
    [threadId, clean(question), clean(reply), toJson(messages), route, model],
  );
  if (pendingAction) {
    await pool.query('UPDATE chat_threads SET pending_action = $2 WHERE id = $1', [threadId, toJson(pendingAction)]);
  }
}

/**
 * Takes the waiting booking or cancellation off the thread, so it lives for one message only.
 * Only one request can take it: a double click on "Yes" cannot run it twice.
 */
export async function takePendingAction(thread) {
  if (!thread.pending_action) return null;
  const { rowCount } = await pool.query(
    'UPDATE chat_threads SET pending_action = NULL WHERE id = $1 AND pending_action = $2::jsonb',
    [thread.id, JSON.stringify(thread.pending_action)],
  );
  return rowCount ? thread.pending_action : null;
}

/** The conversation as the chat window shows it. */
export async function listMessages(threadId) {
  const { rows } = await pool.query(
    'SELECT question, reply FROM chat_turns WHERE thread_id = $1 ORDER BY id DESC LIMIT 50',
    [threadId],
  );
  return rows.reverse().flatMap(({ question, reply }) => [
    { from: 'user', text: question },
    { from: 'bot', text: reply },
  ]);
}
