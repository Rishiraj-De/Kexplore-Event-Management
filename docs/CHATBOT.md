# The Eventon chatbot

The **Ask Eventon** button on every page opens a chat that answers questions about the site, finds events, and books or cancels tickets for the signed-in user.

<img src="screenshots/chat-light.jpg" alt="The chat window asking to confirm a booking, drawn as a ticket with Yes and No buttons" width="100%" />

1. [How a message is answered](#how-a-message-is-answered)
2. [Where to find what](#where-to-find-what)
3. [Set it up](#set-it-up)
4. [Add your own documents](#add-your-own-documents)
5. [Tests and evals](#tests-and-evals)
6. [When something is down](#when-something-is-down)
7. [Design decisions](#design-decisions)

## How a message is answered

[`chat.js`](../server/src/chat/chat.js) is the whole chatbot on one page. Every message goes through the same steps:

```mermaid
flowchart TD
    M([Message]) --> A[1. Is a booking waiting for a yes or no?]
    A -->|no| B[2. Is it a known attack?]
    A -->|yes| X([Do it or drop it])
    B -->|no| C[3. Is the answer saved in Redis?]
    B -->|yes| N1([Refuse])
    C -->|no| R[4. Router: a small model picks a route]
    C -->|yes| H([Send the saved answer])
    R -->|faq| F[5. Small model + our documents]
    R -->|agent| T[5. Strong model + tools]
    R -->|off_topic| N2([Refuse])
    F --> O[6. Is a ticket code or email made up?]
    T --> O
    O -->|no| S([Send the answer])
    O -->|yes| N3(["Say 'I am not sure'"])
```

Whatever the path, the question and its answer are saved in Postgres at the end.

## Where to find what

| Part | File in `server/` | In one sentence |
| --- | --- | --- |
| Pipeline | [`src/chat/chat.js`](../server/src/chat/chat.js) | Runs the steps above in order. Read this first |
| RAG | [`src/chat/rag.js`](../server/src/chat/rag.js) | Finds the four document chunks closest to the question and lets the model answer from them |
| Tools | [`src/chat/tools.js`](../server/src/chat/tools.js) | Search events, event details, my tickets, search the documents, book, cancel |
| Agent | [`src/chat/agent.js`](../server/src/chat/agent.js) | The loop: the model asks for a tool, our code runs it, the model sees the result |
| Guardrails | [`src/chat/guardrails.js`](../server/src/chat/guardrails.js) | Checks before the model, after the model, and what counts as a "yes" |
| Memory | [`src/chat/memory.js`](../server/src/chat/memory.js) | One thread per conversation in Postgres ([tables](../server/src/chat/schema.sql)) |
| FAQ cache | [`src/chat/cache.js`](../server/src/chat/cache.js) | Keeps answers to frequently asked questions in Redis for a day |
| Model routing | [`src/chat/router.js`](../server/src/chat/router.js) | Sorts each message into `faq`, `agent` or `off_topic` |
| Fallback model | [`src/chat/llm.js`](../server/src/chat/llm.js) | Tries the next model when the first one is not available |
| Evals | [`evals/`](../server/evals) | Example conversations that grade the chatbot |

The chat window is [`ChatWidget.jsx`](../client/src/components/chat/ChatWidget.jsx) in `client/`.

| Job | First choice | Fallback |
| --- | --- | --- |
| Router and answers from documents | Claude Haiku 5.5 (small, cheap) | Claude Sonnet 5.6 |
| Agent with tools | Claude Opus 5.6 (strong) | Claude Sonnet 5.6 |

To use other models, change `MODELS` at the top of `llm.js`.

## Set it up

The chatbot needs four things. Until they are set, the website works as before and the chat button stays hidden.

| Variable | What it is | Where to get it |
| --- | --- | --- |
| `DATABASE_URL` | Postgres with the pgvector extension | For example [Neon](https://neon.com), whose free plan includes pgvector. In the connection string, change `sslmode=require` to `sslmode=verify-full`, otherwise the driver prints a warning |
| `REDIS_URL` | Redis | For example [Upstash](https://upstash.com), which has a free plan |
| `ANTHROPIC_API_KEY` | Claude API key | [Claude Console](https://platform.claude.com). Set a monthly [spend limit](https://platform.claude.com/spending/spend-limits) there too |
| `VOYAGE_API_KEY` | Embeddings, to search the documents by meaning | In your MongoDB Atlas project: **AI Model APIs → Create model API key** |

**On your computer**, add the variables to `server/.env`. Then:

```bash
cd server
npm install
ant auth login   # or set ANTHROPIC_API_KEY, ant CLI: https://platform.claude.com/docs/en/cli-sdks-libraries/cli/quickstart
npm run ingest   # loads the documents, and creates the tables
npm run dev
```

If you prefer Postgres and Redis in Docker:

```bash
docker run -d -p 5432:5432 -e POSTGRES_PASSWORD=postgres pgvector/pgvector:pg17
docker run -d -p 6379:6379 redis:8
# DATABASE_URL=postgresql://postgres:postgres@localhost:5432/postgres
# REDIS_URL=redis://localhost:6379
```

**On Render**, add the four variables by hand under *Environment* of the API service. `render.yaml` lists them, but Render does not ask for new ones on a service that already exists. After the deploy, `/api/health` shows `"chat": true` and the button appears. The documents have to be loaded into the same `DATABASE_URL` that Render uses.

Good to know:

- Without a payment method, Voyage allows only [3 requests per minute](https://www.mongodb.com/docs/voyageai/management/rate-limits/). `npm run ingest` then waits by itself, and the chat uses keyword search when the limit is reached.
- Claude receives the conversation, the user's name and what the tools return (events, and this user's tickets). After a booking, the conversation includes the user's email address and phone number. Voyage receives the documents and the text of help questions.
- Claude Opus 5.6 requires that requests are kept for 30 days. If your Claude account has zero data retention, use `claude-opus-5-5`.

## Add your own documents

1. Put `.md` or `.txt` files into [`server/knowledge/`](../server/knowledge). Save Word and PDF files as text first.
2. Run `npm run ingest`. It replaces everything that was loaded before and clears the saved answers in Redis.

A document is cut at its headings, so give each topic its own heading, best as a question: `## How do I cancel a booking?`

`eventon-help.md` is a starter that describes how the site works today. Change it or delete it. This repository is public, so only add documents that everybody may read.

## Tests and evals

| | `npm test` | `npm run evals` |
| --- | --- | --- |
| Question it answers | Does our code work? | Does the chatbot give good answers? |
| Uses real models | No, runs offline and in CI | Yes, needs the keys and costs a little |
| When to run | On every change | After changing a prompt, a model or a document |

The evals are 26 short conversations in [`cases.js`](../server/evals/cases.js), in five groups: routing, RAG, tools, memory and guardrails. One case looks like this:

```js
{ type: 'tools', say: 'Book 2 tickets for {event}. My phone number is 9876543210.', tools: ['book_ticket'], asks: 'book', booking: { tickets: 2, phone: '+919876543210' } },
```

Hard facts (which route, which tool, how many tickets) are checked by code. The wording of an answer is different every time, so a second model compares it with the expected answer. `npm run evals -- rag` runs one group only.

Before the first run, load the documents (`npm run ingest`) and make sure there are two upcoming events with free seats (`npm run seed` adds demo events). The evals book one seat for a test user in the database from `MONGODB_URI` and release it at the end.

When you find a wrong answer in real life, add it as a case first and fix it second.

## When something is down

| What fails | What the user notices |
| --- | --- |
| A Claude model is overloaded, rate limited, too slow or retired | Nothing, the fallback model answers |
| All Claude models | A message to try again in a minute. The website works |
| Voyage | Nothing, the documents are searched by keyword instead of meaning |
| Redis | Nothing, every question goes to a model |
| Postgres | The chat shows an error. The website works |

## Design decisions

**Why a router instead of one model for everything?**
Cost and speed. Most questions are simple and their answer is already in the documents, so a small model is enough. The strong model costs 40 times more per token and is only used when the bot has to choose tools. When the router is not sure or fails, it picks the agent, because the agent can search the documents too.

**How does the RAG work?**
Loading: each document is cut into chunks of up to 1,200 characters, and each chunk is turned into an embedding, a list of 1,024 numbers that describes its meaning. Asking: the question becomes an embedding too, and Postgres returns the four chunks with the smallest cosine distance. The model may only answer from those chunks and has to say so when the answer is not there.

**Why pgvector and not a separate vector database?**
Postgres is needed for the memory anyway, so one database does both jobs. With a few hundred chunks it can compare all of them in milliseconds, without an index. From tens of thousands of chunks on, an HNSW index would make sense.

**When RAG, when a tool?**
RAG is for text that rarely changes, such as rules. Tools are for live data and for actions. Free seats change every minute, so they have to come from the database.

**How is a wrong booking prevented?**
The model cannot book. `book_ticket` only prepares the booking, our code shows the details, and only a "yes" from the user runs it. The booking itself goes through the same function as the website (`services/registrations.js`), with the same checks and the same MongoDB transaction, so the bot cannot oversell an event.

**Can the bot be talked into showing someone else's tickets?**
No. The tools take the user from the login session, so the model cannot name another user and only gets what this user sees under *My Tickets*. A ticket code that belongs to someone else gets the same reply as a code that does not exist.

**What about prompt injection?**
Pattern checks stop the well-known tricks, and the router refuses what has nothing to do with Eventon. Both can be fooled. What makes a trick harmless is that the tools can only do what this user may do anyway, and nothing is booked or cancelled without a "yes".

**How does the memory work?**
Each conversation is a thread with its own id that belongs to one user. Every question is saved as one row with its answer and the tool calls in between, and the last 10 rows are sent to the model with the next message. A tool call and its result stay in the same row, because the API refuses one without the other.

**Why Postgres for the memory and Redis for the cache?**
The memory must not get lost, so it belongs in a database on disk. A cache may disappear at any time, and Redis is fast and deletes old entries by itself.

**Why are only FAQ answers cached?**
They are the same for everybody. An answer about someone's tickets or about free seats is private or soon outdated. Messages of one or two words, such as "yes", are not cached either, because they only make sense in their conversation.

**When does the fallback model step in?**
When the first model is overloaded, rate limited, retired, slower than 25 seconds, or refuses to answer. Not for a bad request or a wrong API key: those fail on every model, so the error goes to the log.

**What stops a double click on "Yes" from booking twice?**
The waiting booking is taken off the thread with one SQL `UPDATE` that only one request can win. The unique index in MongoDB is the second safety net.

**Why no framework such as LangChain?**
The agent loop is about 30 lines. Without a framework every step is visible, easy to test and easy to explain.

**What could come next?**
Showing the answer while it is being written, a cache that matches by meaning instead of by words, summaries of old turns instead of dropping them, and running the evals before every deploy.
