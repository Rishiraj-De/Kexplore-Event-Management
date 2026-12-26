import { createTables, pool } from '../config/postgres.js';
import { runAgent } from './agent.js';
import { cacheAnswer, connectCache, getCachedAnswer } from './cache.js';
import { isGrounded, isNo, isYes, looksLikeAttack } from './guardrails.js';
import { loadMemory, openThread, saveTurn, takePendingAction } from './memory.js';
import { answerFromDocs } from './rag.js';
import { chooseRoute } from './router.js';
import { runAction } from './tools.js';

const OFF_TOPIC = 'I can only help with Eventon: finding events, booking or cancelling your tickets, and questions about how the site works.';
const NOT_SURE = 'I am not sure about that one. You can check your tickets in My Tickets, or ask me in another way.';
const TROUBLE = 'Sorry, I cannot answer right now. Please try again in a minute. You can still book on any event page and cancel in My Tickets.';

/** One message in, one reply out. This is the whole chatbot, so read it first. */
async function answer(thread, message, user) {
  // 1. A booking or cancellation is waiting for a yes or no. No model needed.
  const action = await takePendingAction(thread);
  if (action && isYes(message)) return { route: 'confirmed', ...(await runAction(action, user)) };
  if (action && isNo(message)) return { route: 'declined', reply: 'Okay, nothing was changed.' };

  // 2. Input guardrail.
  if (looksLikeAttack(message)) return { route: 'blocked', reply: OFF_TOPIC, messages: [] };

  // 3. Redis: did somebody ask this before?
  const cached = await getCachedAnswer(message);
  if (cached) return { route: 'cache', reply: cached };

  // 4. The router: a small model picks who answers.
  const history = await loadMemory(thread.id);
  const route = await chooseRoute(message, history.at(-1)?.content);
  if (route === 'off_topic') return { route, reply: OFF_TOPIC, messages: [] };

  // 5. The small model with our documents, or the strong model with tools.
  const result = route === 'faq' ? await answerFromDocs(message) : await runAgent(message, history, user);

  // 6. Output guardrail.
  const source = [message, user.email, JSON.stringify(history), result.source].join(' ');
  if (!result.reply || (!result.pendingAction && !isGrounded(result.reply, source))) {
    return { route: 'blocked', reply: NOT_SURE, messages: [] };
  }

  // 7. Same answer for everyone? Then the next person gets it from Redis.
  //    Unless no document was found, because then the answer is only "I don't know".
  if (route === 'faq' && result.source) await cacheAnswer(message, result.reply);
  return { route, ...result };
}

export async function handleMessage({ threadId, message, user }) {
  const thread = await openThread(threadId, String(user._id));

  let result;
  try {
    result = await answer(thread, message, user);
  } catch (err) {
    console.error('✖ Chat failed:', err);
    result = { route: 'error', reply: TROUBLE, messages: [] };
  }

  // Blocked and failed turns have messages: [] so the user sees them, but the model never does.
  result.messages ??= [
    { role: 'user', content: message },
    { role: 'assistant', content: result.reply },
  ];
  await saveTurn(thread.id, { ...result, question: message });
  return { threadId: thread.id, ...result };
}

/** Called once when the server starts. Whatever fails here, the website still runs. */
export async function startChat() {
  connectCache().catch((err) => console.warn('⚠ Chatbot runs without Redis:', err.message));
  try {
    await createTables();
    const { rows } = await pool.query('SELECT count(*)::int AS chunks FROM doc_chunks');
    console.info(`✔ Chatbot ready with ${rows[0].chunks} document chunks`);
    if (!rows[0].chunks) console.warn('⚠ No documents yet. Run: npm run ingest');
  } catch (err) {
    console.error('✖ Chatbot could not start:', err.message || err.code);
  }
}
