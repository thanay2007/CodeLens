<p align="center">
  <img src="src/app/icon.svg" width="72" height="72" alt="">
</p>

<h1 align="center">CodeLens</h1>

<p align="center"><strong>Understand a GitHub codebase before you read it file by file.</strong></p>

<p align="center">
  <a href="#features">Features</a> ·
  <a href="#quick-start">Quick start</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#api-reference">API reference</a> ·
  <a href="#deployment">Deployment</a>
</p>

CodeLens is a developer onboarding and repository analysis workspace. Paste a **public GitHub repository URL** to get a repository guide, an interactive architecture map, and a code tour. Follow an entry point into its source, ask questions with file and line citations, and return to the same review later. Each analysis is pinned to a commit so the guide and source references describe the same version of the repository.

## Features

| Feature                      | What you can do                                                                                                                            |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| **Repository analysis**      | Track analysis progress, cancel an in-flight job, and inspect the detected languages, dependencies, entry points, and technologies.        |
| **Interactive architecture** | Expand and zoom through components and data flows, open related source files, and export the diagram as Mermaid.                           |
| **Repository guide**         | Read how the repository is organized and how detected components fit together. Download the guide as a PDF.                                |
| **Code Tour**                | Browse the committed file tree and open syntax-highlighted text previews. Large or deferred text files can load on demand.                 |
| **Repository chat**          | Ask questions about analyzed code and get streamed answers with links to source lines. Completed conversations are saved and can be reset. |
| **Search and history**       | Find saved reviews, files, and conversations from the workspace search. Reopen previous reviews or remove them from history.               |

Source inspection, guides, architecture, and Code Tour work in local mode without AI credentials. Gemini or Groq adds model-generated explanations and chat. Pinecone optionally adds semantic source retrieval for chat.

## Quick start

Use **Node.js 22.18 or newer** with npm. From the repository root, run:

```bash
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000) and paste a public GitHub repository URL, such as `https://github.com/octocat/Spoon-Knife`. Local mode uses one workspace and saves reviews in SQLite under `.data/`.

### Configure integrations

Copy [.env.example](.env.example) to `.env.local`, fill in the services you want, and restart the dev server. Keep `.env.local` out of Git.

| Service         | Variables                                                        | What they enable                                                                                                                                                                                                                    |
| --------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Clerk           | `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`          | Sign-in. Required for hosted workspaces and private PostgreSQL history. The publishable key must be available at build time.                                                                                                        |
| Neon PostgreSQL | `CODELENS_DATABASE_URL`, `CODELENS_HISTORY_KEY`                  | Encrypted per-user history. Apply the [workspace migrations](postgres/migrations/) and use the pooled URL for the restricted `codelens_app` role. Keep the same 32-byte hex history key across deployments that share the database. |
| Gemini          | `GEMINI_API_KEY`, `GEMINI_MODEL`                                 | Primary provider for guides, architecture, and chat. The default model is `gemini-3.1-flash-lite`.                                                                                                                                  |
| Groq            | `GROQ_API_KEY`, `GROQ_MODEL`                                     | Alternative provider when Gemini is unavailable. The default model is `openai/gpt-oss-120b`.                                                                                                                                        |
| Pinecone        | `PINECONE_API_KEY`, `PINECONE_INDEX`, `PINECONE_EMBEDDING_MODEL` | Optional hosted embeddings and vector retrieval. The default model, `multilingual-e5-large`, uses a 1024-dimensional dense cosine index.                                                                                            |
| GitHub          | `GITHUB_TOKEN`                                                   | Raises the GitHub REST API rate limit for public repository analysis.                                                                                                                                                               |

`CODELENS_DATA_DIR` sets the SQLite storage location. `DATABASE_URL` is reserved for legacy PostgreSQL snapshot storage. Reanalyze a repository after enabling model generation or vector indexing so CodeLens can create the new assets.

## Architecture

The React workspace runs on the Next.js App Router with TypeScript and Tailwind CSS. Next.js route handlers own GitHub, database, and model access. Clerk resolves the workspace identity, and the server scopes history and conversations to that account.

```mermaid
flowchart TD
    Workspace["CodeLens workspace"] --> API["Next.js route handlers"]
    Clerk["Clerk sign-in"] --> API
    API --> Ingestion["Background repository analysis"]
    API --> Chat["Streaming repository chat"]
    API --> Store["Workspace history and job state"]
    Ingestion --> GitHub["GitHub source at a pinned commit"]
    Ingestion --> Store
    Ingestion --> Models["Gemini or Groq"]
    Ingestion -.-> Pinecone["Optional Pinecone retrieval"]
    Chat --> GitHub
    Chat --> Models
    Chat -.-> Pinecone
    Chat --> Store
    Store --> Database["Neon PostgreSQL or local SQLite"]
```

1. **Ingest.** Resolve the default branch to a commit, list the Git tree, and prioritize entry points and manifests for inspection. CodeLens withholds sensitive paths and redacts detected secret values before source previews and integrations.
2. **Analyze.** Build a source-based guide and architecture map. With a model enabled, enrich both from the inspected code. Optional Pinecone indexing embeds redacted source chunks for retrieval.
3. **Store and reopen.** Persist job progress, reports, and completed chat turns. In the Neon setup, CodeLens encrypts repository links, names, reports, and messages before storing them. Source previews are fetched from the pinned GitHub commit.
4. **Recover and clean up.** A background job uses a 270-second SQL lease. Client polling can restart an interrupted analysis after its lease expires, up to three attempts. Deleting a review removes its history and conversation and queues cleanup of its Pinecone vectors.

The workspace permits up to two active analyses, 10 analysis starts per hour and 30 per day, and 15 chat requests per minute and 150 per day. The [deployment guide](DEPLOYMENT.md#private-postgresql-history) covers database permissions, encryption, and provider data handling.

### Where to look in the code

| Path                                                     | Responsibility                                                                        |
| -------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| [`src/components/dashboard/`](src/components/dashboard/) | Workspace, interactive architecture, guide export, Code Tour, and chat UI             |
| [`src/app/api/`](src/app/api/)                           | Route handlers for repositories, files, search, chat, and health                      |
| [`src/lib/server/`](src/lib/server/)                     | GitHub ingestion, source inspection, generation, retrieval, and workspace persistence |
| [`postgres/migrations/`](postgres/migrations/)           | Private schema, restricted database role, and row-level security                      |
| [`tests/`](tests/)                                       | Source, persistence, streaming, and browser regression tests                          |

## API reference

These same-origin routes power the web workspace. Hosted repository and chat calls require a Clerk session. The default local workspace is available without sign-in. JSON request bodies use `Content-Type: application/json`.

| Method   | Path                                  | Input and result                                                                                                                       |
| -------- | ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| `GET`    | `/api/health`                         | Returns `{"status":"ok"}`.                                                                                                             |
| `GET`    | `/api/workspace`                      | Returns database mode and integration availability flags.                                                                              |
| `GET`    | `/api/repositories`                   | Lists the current workspace’s saved reviews.                                                                                           |
| `POST`   | `/api/repositories`                   | Accepts `{ url, requestId? }`. Returns `202 Accepted` with an analysis ID. Use the same optional UUID v4 to retry a submission safely. |
| `GET`    | `/api/repositories/:id`               | Polls analysis progress and returns the report when it is ready.                                                                       |
| `DELETE` | `/api/repositories/:id`               | Removes the review and its saved conversation.                                                                                         |
| `POST`   | `/api/repositories/:id/cancel`        | Cancels the analysis.                                                                                                                  |
| `GET`    | `/api/repositories/:id/file?path=...` | Returns the text preview of a repository-relative file at the pinned commit.                                                           |
| `GET`    | `/api/repositories/search?q=...`      | Searches saved reviews, source, and conversations in the current workspace. The query must be 2–160 characters.                        |
| `GET`    | `/api/chat?repositoryId=...`          | Returns saved conversation messages and citations.                                                                                     |
| `POST`   | `/api/chat`                           | Accepts `{ repositoryId, question }`. Streams newline-delimited JSON with `sources`, `delta`, and `done` or `error` events.            |
| `POST`   | `/api/chat/reset`                     | Accepts `{ repositoryId }` and clears the saved conversation.                                                                          |

Try the analysis endpoint against the default local development server, then poll `/api/repositories/:id` with the returned ID.

```bash
curl -sS http://localhost:3000/api/repositories \
  -H 'Content-Type: application/json' \
  --data '{"url":"https://github.com/octocat/Spoon-Knife"}'
```

## Deployment

Vercel runs the Next.js app and Neon stores the hosted history. Configure the variables for each Vercel environment, use Clerk development keys for a protected preview, and configure a verified domain and Clerk production keys for a public release. The host must allow up to **300 seconds for repository analysis** and **90 seconds for chat**.

See [DEPLOYMENT.md](DEPLOYMENT.md) for Neon provisioning, Vercel configuration, Docker, AWS, and the launch checklist.

## Development checks

```bash
npm test
npm run typecheck
npm run format:check
npm run build
npx playwright install chromium
npm run test:browser
```

[GitHub Actions](.github/workflows/ci.yml) runs the automated checks and saves browser failure traces. For a live GitHub smoke test, run `npm run smoke` against a running local development server in the default workspace with Clerk and model integrations disabled.

## Project credits

- Interface components draw on [shadcn/ui](https://ui.shadcn.com/docs/components/button) and [Aceternity Spotlight](https://ui.aceternity.com/components/spotlight).
- CodeLens uses [Mermaid](https://mermaid.js.org/) for diagrams and [LangChain code splitting](https://docs.langchain.com/oss/javascript/integrations/splitters/code_splitter) for retrieval chunks.
