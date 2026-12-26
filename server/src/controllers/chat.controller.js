import { handleMessage } from '../chat/chat.js';
import { listMessages, openThread } from '../chat/memory.js';
import { env } from '../config/env.js';
import { HttpError } from '../utils/helpers.js';

export function requireChat(_req, _res, next) {
  if (!env.chatEnabled) throw new HttpError(503, 'The chat is not set up on this server');
  next();
}

export async function sendMessage(req, res) {
  const { threadId, reply, route, model, pendingAction, registration } = await handleMessage({ ...req.valid.body, user: req.user });
  res.json({ threadId, reply, route, model, confirm: Boolean(pendingAction), registration });
}

export async function getThread(req, res) {
  const thread = await openThread(req.valid.params.threadId, String(req.user._id));
  res.json({ messages: await listMessages(thread.id), confirm: Boolean(thread.pending_action) });
}
