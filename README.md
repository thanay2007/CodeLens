# CodeLens

**Big codebase. Clear picture.** An AI-powered developer onboarding and codebase intelligence workspace, built with Next.js App Router, Tailwind CSS v4, Framer Motion, shadcn-style Radix UI components, an adapted Aceternity Spotlight, and Mermaid.

## Run locally

Use **Node.js 22.18+** and npm:

```bash
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000). The development server binds to loopback. Without credentials, the app can still ingest public source files, save history, explain source structure, and show code tours.

The scripts use Next.js's supported Webpack bundler because the development Windows host's Turbopack CSS worker crashes. Remove `--webpack` if you prefer Turbopack in a compatible environment.

Browser regression checks catch hydration failures that a successful HTTP response
or production build cannot detect. Stop the development server first, then run
`npx playwright install chromium` and `npm run test:browser`. The tests start a
development server on port 3020 and exercise reloads, documentation, code tours,
expandable architecture, source highlighting, and repository history. CI saves browser failure traces.

## Configure integrations

Copy `.env.example` to `.env.local`. Never put service secrets in browser variables or commit them.

| Variable                            | Purpose                                                                                  |
| ----------------------------------- | ---------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | Clerk public browser configuration; available at build time                              |
| `CLERK_SECRET_KEY`                  | Server authentication; required for production workspace access                          |
| `GITHUB_TOKEN`                      | Optional server-side token to increase GitHub public API limits                          |
| `GEMINI_API_KEY`                    | Primary provider for the repository guide, architecture, and assistant                   |
| `GEMINI_MODEL`                      | Defaults to `gemini-3.1-flash-lite`                                                      |
| `GROQ_API_KEY`                      | Fallback for documentation, architecture, and streamed chat                              |
| `GROQ_MODEL`                        | Defaults to `openai/gpt-oss-120b`. Confirm availability in your Groq account.            |
| `PINECONE_API_KEY`                  | Pinecone vector storage and hosted embedding inference                                   |
| `PINECONE_INDEX`                    | Existing dense vector index name                                                         |
| `PINECONE_EMBEDDING_MODEL`          | Defaults to `multilingual-e5-large`; use a 1024-dimensional cosine index for this model  |
| `SUPABASE_DATABASE_URL`             | Private per-user history using the restricted Supabase database role                     |
| `SUPABASE_DATABASE_CA`              | PEM certificate for verifying the Supabase database connection                           |
| `CODELENS_HISTORY_KEY`              | Server-only 32-byte hex key for Supabase history encryption and pseudonymous account IDs |
| `DATABASE_URL`                      | PostgreSQL persistence for hosted/serverless deployments                                 |
| `CODELENS_DATA_DIR`                 | Optional persistent SQLite directory; defaults to `.data` during development             |

**Groq does not supply the embedding model.** This implementation uses Pinecone's hosted inference for document and query embeddings, validates dimensions before upsert, and saves the embedding model with each snapshot. The current Pinecone SDK/adapter uses the legacy dense vector API. Create a compatible vector index rather than a document/records-only index. The app does not create paid resources automatically.

Restart after changing configuration, then **reanalyze** a repository to generate assets or create its vector index. Provider errors appear in the analysis status.

## Implemented flow

1. A public GitHub URL starts a background analysis pinned to the default branch commit. The complete Git tree is listed, including binary files, protected paths, symbolic links, and submodule references.
2. The background scan prioritizes entry points and manifests. Files over 4 MiB, files deferred when the scan reaches its time or memory budget, and individual download failures remain available for on-demand loading in Code Tour. Code Tour renders the committed hierarchy and loads individual text previews. Credential-bearing paths remain listed with their contents withheld. Detected secret values are redacted before previews, analysis, and integrations.
3. Source inspection builds a repository guide covering entry points, folders, dependencies, routes, models, and configuration when detected. The architecture branches expand from major components down to source files and operations. Gemini writes a plain-English guide and enriches the map from repository evidence. Groq runs if Gemini is unconfigured or the generation attempt fails.
4. Pinecone optionally embeds code chunks in a separate namespace for each analysis. Chat uses the semantic index when available and searches source when indexing is unavailable. The guide and map remain usable if indexing times out.

The workspace includes search, analysis progress and cancellation, documentation and Mermaid exports, the repository file tree, and per-entry history deletion.

## Persistence, authentication, and limits

Local development uses SQLite in ignored .data storage. For private hosted history, configure Supabase with the migration and server settings in [DEPLOYMENT.md](DEPLOYMENT.md#supabase-history). The legacy DATABASE_URL and SQLite modes store source snapshots and completed conversations locally to their configured databases.

With Supabase, each signed-in Clerk user has a workspace with a pseudonymous account ID, review history, and saved conversations. CodeLens encrypts repository links, names, analysis summaries, and conversation messages before writing them to Supabase. It fetches source previews from the pinned GitHub commit. Optional Gemini, Groq, and Pinecone features send redacted source excerpts or chunks and, for chat, the current conversation to those providers. Pinecone is used for vector embeddings and source references.

The app has no admin history view. Supabase client roles have no access to the workspace schema. Database operators with privileged access can see operational metadata and ciphertext. Decrypting repository history also requires the separate application key. Deletion removes the live history record and any associated Pinecone namespace. Provider backups can retain prior records according to their retention settings.

Jobs execute with Next.js `after()` and a 270-second SQL lease. A stopped job may be reclaimed when its owner polls after the lease expires, for up to three attempts. Cancellation prevents further persisted worker writes. In-flight provider requests may finish before cancellation is observed. This is not a standalone durable queue; use a dedicated worker for guaranteed processing without client polling or for larger repositories.

Durable quotas currently permit 10 analysis starts/hour, 30/day, two active analyses, 15 chat requests/minute, and 150/day per workspace. Chat generation is serialized per repository to prevent overlapping turns from overwriting history. Development without Clerk uses a single local workspace. No AST parsing is claimed: recursive splitting prefers language boundaries but can split long functions.

See [DEPLOYMENT.md](DEPLOYMENT.md) for Docker, Vercel, AWS, database, Clerk, and Pinecone setup. A non-root multi-stage Dockerfile and `/api/health` endpoint are included. Create your hosting project, provider accounts, and index during setup. A dedicated job worker is a separate deployment component for larger workloads.

## Folder structure

```text
src/
  app/
    api/
      repositories/route.ts          # List snapshots / enqueue analysis
      repositories/[id]/route.ts     # Progress, assets, resume interrupted jobs
      repositories/[id]/cancel/route.ts
      chat/route.ts                  # Saved history + cited streaming RAG
      chat/reset/route.ts
      workspace/route.ts             # Non-secret integration configuration
      health/route.ts
    globals.css                     # Dark theme and responsive layout
    layout.tsx                      # Optional ClerkProvider
    page.tsx
  components/
    dashboard/                      # Main shell, Mermaid, code tour, Markdown, chat
    ui/                             # Radix/CVA button, modal, Spotlight, brand SVG
  lib/
    server/
      access.ts                     # Clerk identity, request guards
      database.ts                   # SQLite/PostgreSQL adapter and schema
      store.ts                      # Tenant-scoped history, leases, quotas, chat
      github.ts                     # Pinned GitHub ingestion and full tree traversal
      source-analysis.ts            # Filtering, redaction, detection, chunking
      ingestion.ts                  # Background analysis pipeline
      generation.ts                 # Model response validation and graph serialization
      vectors.ts                    # Pinecone embedding, index, retrieval
      clients.ts                    # Server-only service clients
      errors.ts
    chat-stream.ts                  # Incremental NDJSON/UTF-8 decoder
    github-url.ts
    types.ts
    utils.ts
  proxy.ts                          # Clerk middleware for Next.js 16
tests/                              # Source, storage, isolation, generation, RAG tests
scripts/smoke-live.mjs               # Explicit local-server / real GitHub smoke test
Dockerfile
DEPLOYMENT.md
.env.example
.github/workflows/ci.yml
```

## Dependency commands

For this checkout use `npm ci`. To recreate the dependency set manually:

```bash
npm install next react react-dom framer-motion lucide-react @clerk/nextjs groq-sdk @pinecone-database/pinecone@^5.1.2 @langchain/core @langchain/textsplitters @langchain/pinecone mermaid react-markdown remark-gfm react-syntax-highlighter class-variance-authority clsx tailwind-merge @radix-ui/react-slot @radix-ui/react-dialog server-only postgres zod
npm install -D typescript @types/node @types/react @types/react-dom @types/react-syntax-highlighter tailwindcss @tailwindcss/postcss prettier tsx
```

Pinecone's v5 range matches `@langchain/pinecone@1.0.3`'s peer dependency. Upgrade the adapter and SDK together. shadcn/ui and Aceternity distribute component source; the local source is included. Additional components can be added with `npx shadcn@latest add dialog tooltip tabs` or `npx shadcn@latest add @aceternity/background-beams`; review changes before replacing existing styles.

## Verification

```bash
npm test
npm run typecheck
npm run format:check
npm run build
```

To test a **running local development server** against a real public GitHub repository:

```bash
npm run smoke
```

The smoke script creates a saved `octocat/Spoon-Knife` snapshot and consumes GitHub API requests. It checks invalid URLs, cross-origin rejection, full ingestion, immutable commits, and saved history. It does not make paid AI requests.

Tests use temporary SQLite databases and mocked provider responses to check tenant isolation, quotas, exclusive leases, cancellation, redaction, source line citations, schema validation, dimension checks, streaming, and incomplete-turn handling. CI repeats tests, type checking, formatting, and production compilation. Real Clerk login, Gemini/Groq/Pinecone services, and hosted PostgreSQL still require your credentials for live verification. The browser suite covers the dashboard and repository views with mocked repository API responses.

## Documentation and component credits

- [Next.js App Router](https://nextjs.org/docs/app/getting-started/installation) and [after()](https://nextjs.org/docs/app/api-reference/functions/after)
- [Clerk Next.js setup](https://clerk.com/docs/nextjs/getting-started/quickstart)
- [shadcn/ui Button](https://ui.shadcn.com/docs/components/button)
- [Aceternity Spotlight](https://ui.aceternity.com/components/spotlight)
- [LangChain code splitting](https://docs.langchain.com/oss/javascript/integrations/splitters/code_splitter)
- [Groq text generation](https://console.groq.com/docs/text-chat)
- [Pinecone embeddings](https://docs.pinecone.io/guides/inference/generate-embeddings)
- [GitHub tree API](https://docs.github.com/en/rest/git/trees)
