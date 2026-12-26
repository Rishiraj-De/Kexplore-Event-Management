CREATE EXTENSION IF NOT EXISTS vector;

-- One conversation. Only its owner can open it.
CREATE TABLE IF NOT EXISTS chat_threads (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        text NOT NULL,       -- the MongoDB user id
  pending_action jsonb,               -- a booking or cancellation waiting for "yes"
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- The memory: one row per question and its answer.
CREATE TABLE IF NOT EXISTS chat_turns (
  id         bigserial PRIMARY KEY,
  thread_id  uuid NOT NULL REFERENCES chat_threads (id) ON DELETE CASCADE,
  question   text NOT NULL,           -- what the user sees in the chat
  reply      text NOT NULL,
  messages   jsonb NOT NULL,          -- what the model remembers, tool calls included
  route      text NOT NULL,           -- which path answered: cache, faq, agent...
  model      text,                    -- which model answered, to spot fallbacks
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS chat_turns_by_thread ON chat_turns (thread_id, id);

-- The RAG documents, cut into chunks.
CREATE TABLE IF NOT EXISTS doc_chunks (
  id        bigserial PRIMARY KEY,
  source    text NOT NULL,            -- file name
  content   text NOT NULL,
  embedding vector(1024) NOT NULL     -- voyage-4 returns 1024 numbers per text
);
