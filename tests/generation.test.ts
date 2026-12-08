import test from "node:test";
import assert from "node:assert/strict";
import {
  generateAssets,
  guideSections,
  guideWordCount,
} from "../src/lib/server/generation.ts";
import { describeRepository } from "../src/lib/server/repository-insights.ts";
import type { RepositoryData } from "../src/lib/types.ts";

test("Gemini is preferred, Groq is the fallback, and architecture links are checked", async () => {
  const originalFetch = globalThis.fetch,
    originalKey = process.env.GROQ_API_KEY,
    originalGemini = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = "test-gemini-key";
  process.env.GROQ_API_KEY = "test-not-a-real-key";
  const data: RepositoryData = {
    repository: {
      fullName: "a/b",
      url: "https://github.com/a/b",
      description: "Test",
      branch: "main",
      language: "TypeScript",
      stars: 0,
      fileCount: 1,
      truncated: false,
      paths: ["src/db.ts"],
    },
    commitSha: "a".repeat(40),
    files: [
      {
        path: "src/db.ts",
        content: `export const database = connect();
fetch("https://catalog.example/items");`,
        language: "typescript",
        lines: 2,
      },
    ],
    chunks: [],
    coreFiles: [],
    techStack: [],
    languages: {},
    findings: [],
    healthScore: 100,
    assets: null,
    namespace: null,
    embeddingModel: null,
    warnings: [],
    indexedFiles: 1,
    skippedFiles: 0,
  };
  let validGraph = true;
  let geminiAvailable = true;
  let guideAvailable = true;
  let truncateOverview = false;
  let shortGuide = false;
  let longGuide = false;
  let expansionRequests = 0;
  data.assets = describeRepository(data);
  const calls: string[] = [];
  globalThis.fetch = async (input, init) => {
    const gemini = String(input).includes("generativelanguage.googleapis.com");
    calls.push(gemini ? "gemini" : "groq");
    if (gemini && !geminiAvailable)
      return Response.json({ error: "rate limited" }, { status: 429 });
    const body = JSON.parse(String(init?.body));
    if (gemini) {
      assert.equal(body.model, "gemini-3.1-flash-lite");
      assert.equal(
        new Headers(init?.headers).get("authorization"),
        "Bearer test-gemini-key",
      );
    }
    assert.ok(body.messages[0].content.includes("UNTRUSTED DATA"));
    assert.ok(body.messages[1].content.includes(data.commitSha));
    const instruction = body.messages[0].content;
    const guide = instruction.includes(
      gemini
        ? 'exactly these keys: ["Project overview"'
        : 'exact level-two headings in order: ["Project overview"',
    );
    const standalone = instruction.includes(
      "Write only the Markdown body for the section",
    );
    if (guide || standalone) {
      if (gemini) assert.equal(body.max_completion_tokens, undefined);
      else assert.ok(body.max_completion_tokens <= 4_400);
    }
    if (!standalone && (gemini || !guide))
      assert.equal(body.response_format.type, "json_object");
    const respond = (content: string, finishReason = "stop") =>
      Response.json({
        choices: [
          {
            message: { role: "assistant", content },
            finish_reason: finishReason,
          },
        ],
      });
    if (guide && !guideAvailable)
      return Response.json({ error: "rate limited" }, { status: 429 });
    if (
      guide &&
      !shortGuide &&
      truncateOverview &&
      !instruction.includes("The current guide has")
    )
      return respond('{"How the pipeline works":"Cut off', "length");
    if (standalone) {
      if (!instruction.includes('"How the pipeline works"'))
        return respond("Customers query stock through the storefront.");
      const { previousText } = JSON.parse(body.messages[1].content);
      return previousText
        ? respond("The pipeline finishes by returning the validated item list.")
        : respond(
            "The pipeline starts by validating the request.\n\nThe partial sentence should not remain",
            "length",
          );
    }
    const paragraph =
      "The service opens a shared database connection before its handlers read records. "
        .repeat(6)
        .trim();
    const section =
      Array.from({ length: longGuide ? 5 : 2 }, () => paragraph).join("\n\n") +
      "\n\n";
    const expansion = instruction.includes("The current guide has");
    if (expansion) expansionRequests++;
    const response = guide
      ? Object.fromEntries(
          guideSections.map((title) => [
            title,
            shortGuide && !expansion
              ? "The catalog uses a shared database."
              : section +
                (title === "How the pipeline works"
                  ? "The request cycle ends when the handler has returned the stored result."
                  : title === "APIs and integrations"
                    ? "The service calls the catalog API to get its list of items."
                    : title === "Datasets and inputs"
                      ? "The pipeline takes incoming inventory records."
                      : ""),
          ]),
        )
      : {
          architecture: {
            nodes: [{ id: "db", label: "Database" }],
            edges: validGraph ? [] : [{ from: "db", to: "unknown" }],
          },
          explanations: [
            {
              path: "src/db.ts",
              explanation:
                "Creates the shared database connection for this application.",
            },
          ],
          architectureTree: [
            {
              id: "storage",
              title: "Storage",
              description:
                "Manages the database connection used by the service.",
              paths: ["invented.ts", "src/db.ts"],
              children: [
                {
                  id: "connection",
                  title: "Connection",
                  description: "Opens the shared database connection.",
                  paths: ["src/db.ts"],
                  children: [],
                },
              ],
            },
          ],
          flows: [
            {
              from: "storage",
              to: "missing",
              description: "An unverified connection should be discarded.",
            },
          ],
        };
    return respond(
      guide && !gemini
        ? Object.entries(response)
            .map(([title, text]) => `## ${title}\n\n${text}`)
            .join("\n\n")
        : JSON.stringify(response),
    );
  };
  try {
    const assets = await generateAssets(data, new AbortController().signal);
    assert.match(assets.architecture, /^flowchart LR/);
    assert.equal(assets.coreFiles[0].code, data.files[0].content);
    assert.match(assets.coreFiles[0].description, /shared database/);
    assert.deepEqual(calls, ["gemini", "gemini"]);
    assert.ok(guideWordCount(assets.readme) >= 1_000);
    assert.ok(guideWordCount(assets.readme) <= 1_500);
    assert.equal(assets.documentationWords, guideWordCount(assets.readme));
    assert.match(assets.readme, /## 1\. Project overview/);
    assert.match(
      assets.readme,
      /## 3\. Datasets and inputs[\s\S]+inventory records/,
    );
    assert.match(
      assets.readme,
      /## 4\. How the pipeline works[\s\S]+request cycle ends/,
    );
    assert.match(
      assets.readme,
      /## 5\. APIs and integrations[\s\S]+catalog API/,
    );
    assert.match(
      assets.readme,
      /## 8\. Running the project and reading its results/,
    );
    assert.deepEqual(assets.architectureTree?.[0].paths, ["src/db.ts"]);
    assert.equal(assets.architectureTree?.[0].children[0].title, "Connection");
    assert.deepEqual(assets.flows, []);
    assert.deepEqual(assets.reviewFindings, []);
    geminiAvailable = false;
    calls.length = 0;
    const fallback = await generateAssets(data, new AbortController().signal);
    assert.deepEqual(calls.sort(), ["gemini", "gemini", "groq", "groq"]);
    assert.match(fallback.generatedBy!, /gpt-oss/);
    validGraph = false;
    guideAvailable = false;
    const partial = await generateAssets(data, new AbortController().signal);
    assert.equal(partial.architecture, data.assets.architecture);
    assert.ok(partial.documentationWords! < 1_000);
    assert.equal(partial.generatedBy, null);
    assert.match(
      partial.readme,
      /## \d+\. APIs and integrations[\s\S]+catalog\.example/,
    );
    geminiAvailable = true;
    validGraph = true;
    guideAvailable = true;
    shortGuide = true;
    const expanded = await generateAssets(data, new AbortController().signal);
    assert.equal(expansionRequests, 1);
    assert.ok(expanded.documentationWords! >= 1_000);
    assert.match(expanded.readme, /shared database\.[\s\S]+stored result\./);
    shortGuide = false;
    longGuide = true;
    const shortened = await generateAssets(data, new AbortController().signal);
    assert.ok(shortened.documentationWords! >= 1_000);
    assert.ok(shortened.documentationWords! <= 1_500);
    assert.match(
      shortened.readme,
      /## 8\. Running the project and reading its results/,
    );
    longGuide = false;
    truncateOverview = true;
    const resumed = await generateAssets(data, new AbortController().signal);
    assert.match(
      resumed.readme,
      /validating the request[\s\S]+returning the validated item list/,
    );
    assert.doesNotMatch(resumed.readme, /partial sentence|Cut off/);

    const sourceGuide = describeRepository({
      ...data,
      files: [
        ...data.files,
        {
          path: "README.md",
          language: "markdown",
          lines: 20,
          content: [
            "# Catalog",
            "## Overview\n\nThe catalog tracks stock for a storefront.",
            "## Features\n\n" +
              Array.from(
                { length: 10 },
                (_, index) => `- Supports inventory operation ${index + 1}.`,
              ).join("\n"),
            "## Pipeline\n\n### Receive the request\n\nThe request contains a store identifier.\n\n### Return matching results\n\nThe response contains the current stock for that store.",
            "## Usage\n\nCall the catalog from the storefront.\n\n```sh\ncurl https://catalog.example/items\n```",
          ].join("\n\n"),
        },
      ],
    }).readme;
    assert.match(
      sourceGuide,
      /## 1\. Project overview[\s\S]+tracks stock for a storefront/,
    );
    assert.match(
      sourceGuide,
      /## \d+\. Key features[\s\S]+inventory operation 10/,
    );
    assert.match(
      sourceGuide,
      /## \d+\. How the pipeline works[\s\S]+Receive the request[\s\S]+Return matching results/,
    );
    assert.match(
      sourceGuide,
      /## \d+\. Running the project and reading its results[\s\S]+curl https:\/\/catalog\.example\/items/,
    );
  } finally {
    globalThis.fetch = originalFetch;
    if (originalGemini === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = originalGemini;
    if (originalKey === undefined) delete process.env.GROQ_API_KEY;
    else process.env.GROQ_API_KEY = originalKey;
  }
});
