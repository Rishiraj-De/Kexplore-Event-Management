import { createClient } from 'redis';
import { env } from '../config/env.js';

/**
 * Redis cache for frequently asked questions: a repeated question costs no model call.
 * Only answers from the "faq" route are stored. They contain no user data, so everyone can share them.
 * If Redis is down, every lookup is simply a miss and the chat keeps working.
 */

const ONE_DAY = 24 * 60 * 60;

let redis;

export async function connectCache({ keepTrying = true } = {}) {
  if (!env.redisUrl) return;
  redis = createClient({
    url: env.redisUrl,
    socket: { reconnectStrategy: keepTrying && ((attempt) => Math.min(attempt * 1000, 30_000)) },
  });
  redis.on('error', (err) => console.warn('⚠ Redis:', err.message || err.code));
  await redis.connect();
}

export const closeCache = () => redis?.isOpen && redis.destroy();

/** "How do I cancel?" and "how do i cancel" share one key. */
export function cacheKey(question) {
  const words = question.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\s]/gu, '').replace(/\s+/g, ' ').trim();
  return words ? `faq:${words}` : null;
}

export async function getCachedAnswer(question) {
  const key = cacheKey(question);
  if (!key || !redis?.isReady) return null;
  return redis.get(key).catch(() => null);
}

export async function cacheAnswer(question, answer) {
  const key = cacheKey(question);
  if (!key || !redis?.isReady) return;
  await redis.set(key, answer, { EX: ONE_DAY }).catch(() => {});
}

/** Called after new documents are loaded, so nobody gets an old answer. */
export async function clearCache() {
  if (!redis?.isReady) return;
  for await (const keys of redis.scanIterator({ MATCH: 'faq:*' })) {
    if (keys.length) await redis.del(keys);
  }
}
