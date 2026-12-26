import { pool } from '../config/postgres.js';
import { env } from '../config/env.js';
import { callModel, MODELS, textOf } from './llm.js';

/**
 * RAG: answer from our own documents.
 *   npm run ingest: document → chunks → embeddings → Postgres (pgvector)
 *   a question:     question → embedding → closest chunks → model writes the answer from them
 */

const CHUNK_SIZE = 1200; // characters, about 300 tokens
const CHUNKS_PER_ANSWER = 4;

/** Cuts a document at its headings. A long section is cut again between sentences and keeps its heading. */
export function chunkText(text) {
  const chunks = [];
  for (const section of text.split(/\n(?=#{1,6} )/)) {
    const heading = section.match(/^#{1,6} .*\n?/)?.[0] ?? '';
    let chunk = heading;
    for (const sentence of section.slice(heading.length).split(/(?<=\n|[.!?]\s)/)) {
      if (chunk.length + sentence.length > CHUNK_SIZE && chunk !== heading) {
        chunks.push(chunk);
        chunk = heading;
      }
      chunk += sentence;
    }
    if (chunk.slice(heading.length).trim()) chunks.push(chunk);
  }
  return chunks.map((chunk) => chunk.trim());
}

/** Turns texts into vectors. Similar meaning gives vectors that are close together. */
export async function embed(texts, inputType) {
  if (!env.voyageKey) throw new Error('VOYAGE_API_KEY is not set');
  const res = await fetch('https://ai.mongodb.com/v1/embeddings', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.voyageKey}` },
    body: JSON.stringify({ model: 'voyage-4', input: texts, input_type: inputType }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok) throw Object.assign(new Error(`Embedding failed: ${res.status} ${await res.text()}`), { status: res.status });
  const { data } = await res.json();
  return data.map((item) => JSON.stringify(item.embedding)); // "[0.1,0.2,...]" is how pgvector reads a vector
}

/** The chunks closest in meaning to the question. */
export async function searchDocs(question) {
  try {
    const [vector] = await embed([question], 'query');
    const { rows } = await pool.query(
      'SELECT content FROM doc_chunks ORDER BY embedding <=> $1 LIMIT $2', // <=> is cosine distance
      [vector, CHUNKS_PER_ANSWER],
    );
    return rows.map((row) => row.content);
  } catch (err) {
    console.warn('⚠ Vector search failed, using keyword search:', err.message);
    return searchDocsByKeyword(question);
  }
}

/** Backup for when the embedding service is down or rate limited. */
async function searchDocsByKeyword(question) {
  const { rows } = await pool.query(
    `SELECT content
     FROM doc_chunks, (SELECT replace(plainto_tsquery('english', $1)::text, '&', '|')::tsquery AS words) query
     WHERE to_tsvector('english', content) @@ words
     ORDER BY ts_rank(to_tsvector('english', content), words) DESC LIMIT $2`,
    [question, CHUNKS_PER_ANSWER],
  );
  return rows.map((row) => row.content);
}

const SYSTEM = `You are the help assistant of Eventon, a website for finding events and booking tickets.
Answer the question using only the documents. If they do not contain the answer, say that you don't know and don't guess.
If the message is a greeting or thanks, reply in one friendly sentence and mention that you can find events, book or cancel tickets and answer questions.
Answer in the language the user writes in. Write plain text without markdown, one to four short sentences.`;

export async function answerFromDocs(question) {
  const documents = (await searchDocs(question)).join('\n\n');
  const response = await callModel(MODELS.faq, {
    max_tokens: 2000,
    output_config: { effort: 'low' },
    system: SYSTEM,
    messages: [{ role: 'user', content: `<documents>\n${documents}\n</documents>\n\nQuestion: ${question}` }],
  });
  return { reply: textOf(response), model: response.model, source: documents };
}
