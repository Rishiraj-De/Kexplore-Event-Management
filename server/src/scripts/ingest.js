/**
 * Load the chatbot's documents into Postgres.
 *   npm run ingest   → reads every .md and .txt file in server/knowledge and replaces what was loaded before
 */
import { readdir, readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { clearCache, closeCache, connectCache } from '../chat/cache.js';
import { chunkText, embed } from '../chat/rag.js';
import { env } from '../config/env.js';
import { createTables, pool } from '../config/postgres.js';

if (!env.databaseUrl) throw new Error('DATABASE_URL is not set. See docs/CHATBOT.md');

const FOLDER = new URL('../../knowledge/', import.meta.url);
const BATCH = 5; // chunks per request. A free Voyage account allows only about 2,000 tokens per minute

// 1. Read the files and cut them into chunks.
const chunks = [];
for (const file of (await readdir(FOLDER)).sort()) {
  if (!/\.(md|txt)$/i.test(file)) {
    console.warn(`⚠ Skipped ${file}. Save it as .md or .txt first`);
    continue;
  }
  const text = (await readFile(new URL(encodeURIComponent(file), FOLDER), 'utf8')).replaceAll('\r\n', '\n');
  const parts = chunkText(text);
  chunks.push(...parts.map((content) => ({ source: file, content })));
  console.info(`  ${file}: ${parts.length} chunks`);
}
if (!chunks.length) throw new Error('No documents found in server/knowledge');

// 2. Turn every chunk into a vector.
const vectors = [];
while (vectors.length < chunks.length) {
  const batch = chunks.slice(vectors.length, vectors.length + BATCH).map((chunk) => chunk.content);
  try {
    vectors.push(...(await embed(batch, 'document')));
  } catch (err) {
    if (err.status !== 429) throw err;
    console.info(`  ${vectors.length} of ${chunks.length} chunks done. Voyage rate limit reached, trying again in one minute...`);
    await sleep(60_000);
  }
}

// 3. Replace the old chunks in one transaction, so the chat never sees a half-loaded set.
await createTables();
const db = await pool.connect();
await db.query('BEGIN');
await db.query('DELETE FROM doc_chunks');
for (const [i, { source, content }] of chunks.entries()) {
  await db.query('INSERT INTO doc_chunks (source, content, embedding) VALUES ($1, $2, $3)', [source, content, vectors[i]]);
}
await db.query('COMMIT');
db.release();
await pool.end();

// 4. Cached answers may come from the old documents.
try {
  await connectCache({ keepTrying: false });
  await clearCache();
  closeCache();
} catch {
  console.warn('⚠ Could not clear Redis. Old answers can stay for up to one day');
}
console.info(`✔ Loaded ${chunks.length} chunks`);
