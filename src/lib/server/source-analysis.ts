import { createHash } from "node:crypto";
import type { CodeChunk, CoreFile, Finding, SourceFile } from "../types";
import { RecursiveCharacterTextSplitter } from "@langchain/textsplitters";

const protectedPath =
  /(^|\/)(\.env[^/]*|\.npmrc|\.pypirc|credentials[^/]*|secrets?[^/]*|id_rsa[^/]*|id_ed25519[^/]*)(\/|$)|\.(pem|key|p12|pfx|jks|keystore)$/i;
export function eligiblePath(path: string) {
  return !protectedPath.test(path);
}
export function filePriority(path: string) {
  if (
    /(^|\/)(package\.json|requirements\.txt|pyproject\.toml|Cargo\.toml|go\.mod|schema\.prisma)$/.test(
      path,
    )
  )
    return 100;
  if (/(^|\/)readme\.md$/i.test(path)) return 90;
  if (
    /(^|\/)(layout|page|main|app|index|server|db|database|auth|config)\.(tsx?|jsx?|py|go|rs)$/.test(
      path,
    )
  )
    return 80;
  if (/api\/|routes?\//.test(path)) return 70;
  return 50 - Math.min(path.split("/").length, 20);
}
export function languageFor(path: string) {
  if (/^dockerfile(?:\.|$)/i.test(path.split("/").at(-1) ?? ""))
    return "docker";
  const ext = path.split(".").pop()?.toLowerCase();
  return (
    (
      {
        ts: "typescript",
        tsx: "tsx",
        js: "javascript",
        mjs: "javascript",
        cjs: "javascript",
        mts: "typescript",
        cts: "typescript",
        jsx: "jsx",
        py: "python",
        rs: "rust",
        go: "go",
        java: "java",
        json: "json",
        sh: "bash",
        md: "markdown",
        yml: "yaml",
        yaml: "yaml",
        sql: "sql",
        css: "css",
        html: "html",
        xml: "markup",
        svg: "markup",
        toml: "toml",
        cs: "csharp",
        cpp: "cpp",
        cc: "cpp",
        hpp: "cpp",
        c: "c",
        h: "c",
        cxx: "cpp",
        rb: "ruby",
        php: "php",
        swift: "swift",
        kt: "kotlin",
        kts: "kotlin",
        ps1: "powershell",
        bash: "bash",
        scss: "scss",
      } as Record<string, string>
    )[ext || ""] || "text"
  );
}
export function sanitizeSource(
  path: string,
  raw: string,
): { content: string; findings: Finding[] } {
  const findings: Finding[] = [];
  let content = raw.replace(
    /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
    (match, offset: number) => {
      findings.push({
        path,
        line: raw.slice(0, offset).split("\n").length,
        severity: "high",
        message:
          "Private key material detected and redacted before storage and AI processing.",
      });
      return match.replace(/[^\r\n]/g, "*");
    },
  );
  const patterns = [
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/g,
    /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|sk_live_[A-Za-z0-9]{16,}|gsk_[A-Za-z0-9]{30,})\b/g,
    /\b[\w-]*(?:api[_-]?key|secret(?:[_-]access[_-]key)?|password|(?:access[_-]?)?token)["']?\s*[:=]\s*["']([^"'\r\n]{12,})["']/gi,
  ];
  for (const pattern of patterns)
    content = content.replace(pattern, (match, ...args: unknown[]) => {
      const offset = args[args.length - 2] as number;
      if (
        /example|placeholder|your[_ -]|changeme|process\.env|os\.environ|\$\{|redacted/i.test(
          match,
        )
      )
        return match;
      findings.push({
        path,
        line: content.slice(0, offset).split("\n").length,
        severity: "high",
        message:
          "Potential hardcoded credential detected and redacted. Review this location and rotate any real credential.",
      });
      return match.replace(/[^\r\n]/g, "*");
    });
  content.split("\n").forEach((line, index) => {
    if (line.length > 300)
      findings.push({
        path,
        line: index + 1,
        severity: "low",
        message: "Very long line; consider simplifying it for maintainability.",
      });
  });
  // Multiple patterns may identify the same credential; count one signal per source line/severity.
  return {
    content,
    findings: [
      ...new Map(
        findings.map((finding) => [
          `${finding.path}:${finding.line}:${finding.severity}`,
          finding,
        ]),
      ).values(),
    ].slice(0, 30),
  };
}
export function detectStack(files: SourceFile[]) {
  const stack = new Set<string>();
  const dependencies = new Set<string>();
  for (const file of files) {
    if (file.path.endsWith("package.json")) {
      try {
        const value = JSON.parse(file.content);
        for (const key of Object.keys({
          ...value.dependencies,
          ...value.devDependencies,
        }))
          dependencies.add(key);
      } catch {
        /* Non-JSON/redacted manifests remain available in the file tour. */
      }
    }
    if (/(requirements\.txt|pyproject\.toml)$/.test(file.path))
      for (const name of [
        "fastapi",
        "django",
        "flask",
        "sqlalchemy",
        "pydantic",
        "torch",
        "pandas",
        "numpy",
        "scikit-learn",
        "pymoo",
        "sentence-transformers",
        "matplotlib",
      ])
        if (new RegExp(`\\b${name}\\b`, "i").test(file.content))
          stack.add(name);
    if (file.path.endsWith("schema.prisma")) {
      stack.add("Prisma");
      if (/provider\s*=\s*"postgresql"/.test(file.content))
        stack.add("PostgreSQL");
    }
    if (/(^|\/)Dockerfile$/.test(file.path)) stack.add("Docker");
  }
  const mapping: Record<string, string> = {
    next: "Next.js",
    react: "React",
    vue: "Vue",
    svelte: "Svelte",
    express: "Express",
    fastify: "Fastify",
    typescript: "TypeScript",
    tailwindcss: "Tailwind CSS",
    prisma: "Prisma",
    "@prisma/client": "Prisma",
    pg: "PostgreSQL",
    postgres: "PostgreSQL",
    mongoose: "MongoDB",
    "@clerk/nextjs": "Clerk",
    stripe: "Stripe",
    "groq-sdk": "Groq",
    "@pinecone-database/pinecone": "Pinecone",
    "@langchain/core": "LangChain",
  };
  for (const [key, label] of Object.entries(mapping))
    if (dependencies.has(key)) stack.add(label);
  return [...stack];
}
export const sourceExtension =
  /\.(?:[cm]?[jt]sx?|py|java|c|h|cpp|cc|hpp|cxx|cs|go|rs|rb|php|swift|kt|vue|svelte|sql|prisma|graphql)$/i;

const entryName = /(?:^|\/)(?:main|server|index|app|manage|program)\.[^.\/]+$/i;
const routeFile =
  /(?:^|\/)(?:api|routers?|routes?|controllers?)\/|\/route\.[^.]+$/i;
const requestHandler =
  /\b(?:app|router|server)\.(?:get|post|put|patch|delete)\s*\(\s*["']\/|@\w+\.(?:get|post|put|patch|delete|route)\s*\(|\bexport\s+(?:(?:async\s+)?function|const)\s+(?:GET|POST|PUT|PATCH|DELETE)\b/;

function readingRole({
  path,
  content,
}: SourceFile):
  [score: number, label: string, description: string] | undefined {
  if (
    !content.trim() ||
    /(?:^|\/)(?:tests?|__tests__|__mocks__|fixtures?|snapshots?|dist|build|node_modules|vendor|datasets?)(?:\/|$)|(?:^|\/)test_[^/]+$|[._-](?:test|spec|min)\.[^.]+$/i.test(
      path,
    )
  )
    return;
  if (/^readme\.(?:md|markdown|rst|txt)$/i.test(path))
    return [
      135,
      "Project overview",
      "Read the project’s own introduction for its purpose and any setup or usage examples before following the implementation.",
    ];
  if (!sourceExtension.test(path)) {
    if (
      /(?:^|\/)(?:package\.json|requirements\.txt|pyproject\.toml|Cargo\.toml|go\.mod|Dockerfile)$/i.test(
        path,
      )
    )
      return [
        45,
        "Setup and dependencies",
        "Check this file for declared dependencies or build settings once you know which part of the project you want to run.",
      ];
    return;
  }
  if (
    /\b(?:FastAPI|Flask)\s*\(|\b(?:app|server)\.listen\s*\(|\b(?:uvicorn\.run|ListenAndServe)\s*\(/.test(
      content,
    )
  )
    return [
      175 + (entryName.test(path) ? 5 : 0),
      "Server entry point",
      "Start here to see how the server is created and which handlers, middleware, or startup tasks it connects.",
    ];
  if (/\b(?:createRoot|ReactDOM\.render|createApp)\s*\(/.test(content))
    return [
      170,
      "Browser entry point",
      "Follow the first component mounted in the browser to see how the interface and its shared providers are initialized.",
    ];
  if (
    /(?:^|\/)(?:App\.[cm]?[jt]sx?|app\/(?:page|layout)\.[cm]?[jt]sx?)$/i.test(
      path,
    )
  )
    return [
      165,
      "Main application view",
      "Start with the component that assembles the interface. Follow its imports to find the screens, shared components, or data it uses.",
    ];
  if (
    /\b(?:func|fn)\s+main\s*\(|\bstatic\s+void\s+main\s*\(|__name__\s*==\s*["']__main__["']/.test(
      content,
    )
  )
    return [
      174,
      "Program entry point",
      "Read the main function or startup block to see how the program assembles its parts and begins running.",
    ];
  if (requestHandler.test(content))
    return [
      150,
      "Request handling",
      "Find the declared request methods and paths, then follow a handler to see what it receives, calls, and returns.",
    ];
  if (
    entryName.test(path) &&
    !/(?:^|\/)(?:components|utils|helpers|types|styles)\//i.test(path)
  )
    return [
      126,
      "Module entry point",
      "Check what this module imports or exposes, then follow the adjacent implementation to see how those pieces fit together.",
    ];
  if (routeFile.test(path))
    return [
      118,
      "API implementation",
      "Read this file alongside the application's startup or routing code to trace a request into the application.",
    ];
  if (
    /(?:^|\/)(?:services?|workers?|jobs?|pipelines?|core)(?:\/|\.)/i.test(path)
  )
    return [
      108,
      "Application logic",
      "Follow the functions here to see how the application carries out work after an entry point or handler calls it.",
    ];
  if (/(?:^|\/)(?:schema|models?|db|database|migrations?)(?:\/|\.)/i.test(path))
    return [
      80,
      "Data layer",
      "Read this file to see how records or connections are defined and follow callers to see when the application uses them.",
    ];
  if (/(?:^|\/)(?:config|constants|settings|types)(?:\/|\.)/i.test(path))
    return;
  return [
    60,
    "Source implementation",
    "Read the definitions and imports in this file to understand one part of the implementation.",
  ];
}

export function selectCoreFiles(files: SourceFile[]): CoreFile[] {
  return files
    .flatMap((file) => {
      const role = readingRole(file);
      return role ? [{ file, role }] : [];
    })
    .sort(
      (a, b) =>
        b.role[0] - a.role[0] ||
        a.file.path.split("/").length - b.file.path.split("/").length ||
        a.file.path.localeCompare(b.file.path),
    )
    .slice(0, 5)
    .map(({ file, role: [, label, description] }) => ({
      path: file.path,
      code: file.content,
      language: file.language,
      label,
      description,
    }));
}
// Take one passage per file before adding more from any single file. This keeps
// indexing within the analysis worker's time budget even for very large snapshots.
export function selectEmbeddingChunks(chunks: CodeChunk[], limit = 384) {
  if (chunks.length <= limit) return chunks;
  const byPath = new Map<string, CodeChunk[]>();
  for (const chunk of chunks) {
    const group = byPath.get(chunk.path);
    if (group) group.push(chunk);
    else byPath.set(chunk.path, [chunk]);
  }
  const groups = [...byPath.values()].sort(
    (a, b) => filePriority(b[0].path) - filePriority(a[0].path),
  );
  const selected: CodeChunk[] = [];
  for (let round = 0; selected.length < limit; round++) {
    for (const group of groups) {
      if (group[round]) selected.push(group[round]);
      if (selected.length === limit) break;
    }
  }
  return selected;
}

export async function chunkFiles(
  files: SourceFile[],
  signal?: AbortSignal,
): Promise<CodeChunk[]> {
  const chunks: CodeChunk[] = [];
  for (const file of files) {
    signal?.throwIfAborted();
    const language =
      file.language === "python"
        ? "python"
        : ["typescript", "tsx", "javascript", "jsx"].includes(file.language)
          ? "js"
          : file.language === "markdown"
            ? "markdown"
            : null;
    const opts = { chunkSize: 1400, chunkOverlap: 180 };
    const splitter = language
      ? RecursiveCharacterTextSplitter.fromLanguage(language, opts)
      : new RecursiveCharacterTextSplitter(opts);
    const docs = await splitter.createDocuments(
      [file.content],
      [{ path: file.path }],
    );
    for (const [index, doc] of docs.entries()) {
      const loc = doc.metadata.loc?.lines;
      const startLine = Number(loc?.from || 1),
        endLine = Math.min(file.lines, Number(loc?.to || startLine));
      chunks.push({
        id: createHash("sha256")
          .update(`${file.path}:${index}:${doc.pageContent}`)
          .digest("hex")
          .slice(0, 32),
        path: file.path,
        startLine,
        endLine,
        content: doc.pageContent,
      });
    }
  }
  return chunks;
}
