import { readFileSync } from 'node:fs';
import pg from 'pg';
import { env } from './env.js';

/** Postgres stores the chatbot's memory and its document vectors. Events and tickets stay in MongoDB. */
export const pool = new pg.Pool({ connectionString: env.databaseUrl, max: 5, connectionTimeoutMillis: 10_000 });

// Hosted databases close idle connections. Without this listener, that would crash the whole server.
pool.on('error', (err) => console.warn('⚠ Postgres connection dropped:', err.message));

export const createTables = () => pool.query(readFileSync(new URL('../chat/schema.sql', import.meta.url), 'utf8'));
