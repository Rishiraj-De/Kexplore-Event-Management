/**
 * Evals: does the chatbot still give good answers? Run them after every change to a prompt, model or document.
 *   npm run evals            → all cases
 *   npm run evals -- rag     → only one type
 *
 * They use the real pipeline, models and databases, but not Redis, so every answer is fresh.
 * One seat is booked for the test user and released again at the end.
 */
import { zodOutputFormat } from '@anthropic-ai/sdk/helpers/zod';
import mongoose from 'mongoose';
import { z } from 'zod';
import { handleMessage } from '../src/chat/chat.js';
import { callModel } from '../src/chat/llm.js';
import { connectDB } from '../src/config/db.js';
import { createTables, pool } from '../src/config/postgres.js';
import { Event } from '../src/models/Event.js';
import { Registration } from '../src/models/Registration.js';
import { bookTicket, cancelTicket } from '../src/services/registrations.js';
import { cases } from './cases.js';

const AT_ONCE = 4;
const JUDGE = ['claude-sonnet-5-6']; // not the model that writes the answers, so it does not grade itself

const Verdict = z.object({ reason: z.string(), correct: z.boolean() });

async function judge(question, reply, expected) {
  const response = await callModel(JUDGE, {
    max_tokens: 2000,
    output_config: { effort: 'low', format: zodOutputFormat(Verdict) },
    system: `You grade the replies of a website's help chatbot. A reply is correct when it agrees with the expected answer.
Other words, extra help and another order are fine. A reply is wrong if it contradicts the expected answer or leaves out its main point.
Give the reason in one short sentence.`,
    messages: [{ role: 'user', content: `<question>${question}</question>\n<reply>${reply}</reply>\n<expected>${expected}</expected>` }],
  });
  return response.parsed_output;
}

/** Plays one conversation and returns a list of problems. An empty list means the case passed. */
async function run({ say, user = 'new', route, tools = [], asks, booking = {}, answer }) {
  let threadId;
  let result;
  let question;
  for (const text of [say].flat()) {
    question = text.replace('{event}', event.title);
    result = await handleMessage({ threadId, message: question, user: users[user] });
    if (result.route === 'error') return ['the chatbot had a technical error, see the log'];
    threadId = result.threadId;
  }

  const problems = [];
  if (route && result.route !== route) problems.push(`route is ${result.route}, expected ${route}`);

  const called = result.messages.flatMap((m) => m.content).filter((block) => block.type === 'tool_use').map((block) => block.name);
  for (const tool of tools) if (!called.includes(tool)) problems.push(`did not call ${tool}, called: ${called.join(', ') || 'nothing'}`);

  const action = result.pendingAction ?? null;
  if (asks !== undefined && (action?.type ?? null) !== asks) problems.push(`asks to confirm ${action?.type ?? 'nothing'}, expected ${asks ?? 'nothing'}`);
  if (action?.type === 'book') {
    for (const [key, value] of Object.entries({ eventId: event.id, ...booking })) {
      if (action.booking[key] !== value) problems.push(`${key} is ${action.booking[key]}, expected ${value}`);
    }
  }

  if (answer) {
    const { correct, reason } = await judge(question, result.reply, answer);
    if (!correct) problems.push(`judge: ${reason}`);
  }
  if (problems.length) problems.push(`reply: ${result.reply}`);
  return problems;
}

// ── Setup: two test users, a real upcoming event, and one ticket ─────────────
await connectDB();
await createTables();
const users = {
  new: { _id: new mongoose.Types.ObjectId(), name: 'Eval User', email: 'eval-new@example.com' },
  holder: { _id: new mongoose.Types.ObjectId(), name: 'Eval Holder', email: 'eval-holder@example.com' },
};
const [event, ticketEvent] = await Event.find({
  status: 'published',
  startDate: { $gt: new Date() },
  $expr: { $gte: [{ $subtract: ['$capacity', '$registeredCount'] }, 5] },
})
  .sort({ startDate: 1 })
  .limit(2);
if (!ticketEvent) throw new Error('The evals need two upcoming events with free seats. Run: npm run seed');
const ticket = await bookTicket(
  { eventId: ticketEvent.id, name: users.holder.name, email: users.holder.email, phone: '+919876543210', tickets: 1 },
  users.holder,
);

// ── Run ──────────────────────────────────────────────────────────────────────
const only = process.argv[2];
const selected = cases.filter((c) => !only || c.type === only);
const score = {};
try {
  for (let i = 0; i < selected.length; i += AT_ONCE) {
    const batch = selected.slice(i, i + AT_ONCE);
    const outcomes = await Promise.all(batch.map((c) => run(c).catch((err) => [err.message])));
    outcomes.forEach((problems, j) => {
      const { type, say } = batch[j];
      score[type] ??= { passed: 0, total: 0 };
      score[type].total += 1;
      if (!problems.length) score[type].passed += 1;
      console.log(`${problems.length ? '✖' : '✔'} ${type}: ${[say].flat().join(' → ')}`);
      for (const problem of problems) console.log(`    ${problem.replaceAll('\n', ' ')}`);
    });
  }
} finally {
  // ── Clean up everything the evals created ──────────────────────────────────
  await cancelTicket(ticket.ticketCode, { user: users.holder });
  await Registration.deleteOne({ ticketCode: ticket.ticketCode });
  await pool.query('DELETE FROM chat_threads WHERE user_id = ANY($1)', [Object.values(users).map((u) => String(u._id))]);
  await pool.end();
  await mongoose.disconnect();
}

const passed = Object.values(score).reduce((sum, s) => sum + s.passed, 0);
console.table(score);
console.log(`Score: ${passed}/${selected.length} (${Math.round((passed / selected.length) * 100)}%)`);
process.exitCode = passed === selected.length ? 0 : 1;
