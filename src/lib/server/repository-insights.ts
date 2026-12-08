import "server-only";
import { posix } from "node:path";
import type { RootContent } from "mdast";
import remarkParse from "remark-parse";
import { unified } from "unified";
import type { AnalysisAssets, RepositoryData, SourceFile } from "../types";
import {
  formatRepositoryGuide,
  graphToMermaid,
  guideWordCount,
} from "./generation";
import {
  purposeFromReadme,
  runtimeEvidence,
  sourceArchitecture,
} from "./architecture-tree";

const sourceExtension =
  /\.(?:[cm]?[jt]sx?|py|java|c|h|cpp|cc|hpp|cxx|cs|go|rs|rb|php|swift|kt|vue|svelte|sql|prisma|graphql|html?|css)$/i;
const routesPath = /(?:^|\/)(?:app|pages)\/api\/|(?:^|\/)routers?\//i;
const dataPath =
  /(?:^|\/)(?:models?|schemas?|migrations?|database|db)(?:\/|\.)/i;
const entryPath =
  /(?:^|\/)(?:main|server|index|app|manage|page|layout)\.[^.\/]+$/i;
const manifestPath =
  /(?:^|\/)(?:package\.json|requirements[^/]*\.txt|pyproject\.toml|go\.mod|Cargo\.toml|Gemfile|pom\.xml|composer\.json)$/i;

function markdown(text: string) {
  return text.replace(/\s+/g, " ").replace(/[\\`*_{}[\]<>()#+!|]/g, "\\$&");
}

function sourceLink(data: RepositoryData, path: string) {
  return `[${markdown(path)}](${data.repository.url}/blob/${data.commitSha}/${path.split("/").map(encodeURIComponent).join("/")})`;
}

function describeModules(data: RepositoryData) {
  const groups = new Map<string, { paths: string[]; text: number }>();
  const readable = new Set(data.files.map((file) => file.path));
  for (const path of data.repository.paths) {
    const parent = path.includes("/") ? path.split("/")[0] : "(root)";
    const group = groups.get(parent) ?? { paths: [], text: 0 };
    group.paths.push(path);
    if (readable.has(path)) group.text++;
    groups.set(parent, group);
  }
  return [...groups].sort(([a], [b]) => a.localeCompare(b));
}

function signatures(data: RepositoryData, files: SourceFile[]) {
  const routes = new Map<string, string>();
  const models = new Set<string>();
  const mlModels = new Set<string>();
  const configuration = new Set<string>();
  const services = new Map<string, string>();
  for (const file of files) {
    const code = file.content;
    for (const match of code.matchAll(
      /(?:\b(?:app|router|server)\.|@\w+\.)(get|post|put|patch|delete|options|head)\(\s*["'](\/[^"'\r\n]*)["']/gi,
    )) {
      const operation = `${match[1].toUpperCase()} ${match[2]}`;
      if (!routes.has(operation)) routes.set(operation, file.path);
    }
    const nextRoute = file.path.match(
      /(?:^|\/)app\/(api(?:\/.+)?)\/route\.[cm]?[jt]s$/,
    );
    if (nextRoute) {
      const route = nextRoute[1]
        .split("/")
        .filter((part) => !part.startsWith("("))
        .join("/");
      for (const match of code.matchAll(
        /\bexport\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE|OPTIONS|HEAD)\b/g,
      ))
        if (!routes.has(`${match[1]} /${route}`))
          routes.set(`${match[1]} /${route}`, file.path);
    }
    for (const match of code.matchAll(
      /^\s*model\s+(\w+)\s*\{|\bcreate\s+table\s+(?:if\s+not\s+exists\s+)?([\w.]+)\b|\bclass\s+(\w+)\([^\n)]*\b(?:BaseModel|Model|Base|DeclarativeBase)\b[^\n)]*\)/gim,
    )) {
      models.add(
        `- ${markdown(match[1] || match[2] || match[3])} in ${sourceLink(data, file.path)}`,
      );
    }
    for (const match of code.matchAll(
      /\b(?:from_pretrained\(\s*|(?:model|model_name|model_id)\s*=\s*)["']([\w][\w./:-]{2,100})["']/g,
    )) {
      mlModels.add(`- ${markdown(match[1])} in ${sourceLink(data, file.path)}`);
    }
    for (const match of code.matchAll(
      /\b(?:process\.env\.([A-Z][A-Z0-9_]*)|(?:os\.)?(?:getenv|environ\.get)\(\s*["']([A-Z][A-Z0-9_]*)["'])/g,
    ))
      configuration.add(match[1] || match[2]);
    for (const match of code.matchAll(
      /\b(?:fetch|axios(?:\.(?:get|post|put|patch|delete|request))?|(?:requests|httpx)\.(?:get|post|put|patch|delete|request))\(\s*["'\x60]https?:\/\/([a-z\d](?:[a-z\d.-]*[a-z\d])\.[a-z]{2,})(?=[:/?#"'\x60\s]|$)/gi,
    )) {
      if (!services.has(match[1])) services.set(match[1], file.path);
    }
  }
  return { routes, models, mlModels, configuration, services };
}

function folderImports(files: SourceFile[]) {
  const links = new Map<
    string,
    { from: string; to: string; example: string }
  >();
  const paths = new Set(
    files.flatMap((file) => {
      const path = file.path.replace(/\.[cm]?[jt]sx?$/, "");
      return [path, path.replace(/\/index$/, "")];
    }),
  );
  const folders = new Set(
    files
      .filter((file) => file.path.includes("/"))
      .map((file) => file.path.split("/")[0]),
  );
  for (const file of files) {
    if (!/\.[cm]?[jt]sx?$/.test(file.path)) continue;
    const from = file.path.split("/")[0];
    if (from === file.path) continue;
    for (const match of file.content.matchAll(
      /\b(?:from\s*|import\s+|(?:import|require)\(\s*)["'](\.{1,2}\/[^"'\r\n]+)["']/g,
    )) {
      const target = posix
        .join(posix.dirname(file.path), match[1])
        .replace(/\.[cm]?[jt]sx?$/, "");
      const to = target.split("/")[0];
      if (from !== to && folders.has(to) && paths.has(target))
        links.set(JSON.stringify([from, to]), { from, to, example: file.path });
    }
  }
  return [...links.values()];
}

export function describeRepository(data: RepositoryData): AnalysisAssets {
  const modules = describeModules(data);
  const source = data.files.filter((file) => sourceExtension.test(file.path));
  const { routes, models, mlModels, configuration, services } = signatures(
    data,
    source,
  );
  const entries = source.filter((file) => entryPath.test(file.path));
  const manifests = data.files.filter((file) => manifestPath.test(file.path));
  const imports = folderImports(source);
  const architectureTree = sourceArchitecture(data);
  const walkthrough = runtimeEvidence(source);
  const readme = data.files.find((file) =>
    /^readme\.(?:md|markdown)$/i.test(file.path),
  );
  const readmeNodes = readme
    ? unified().use(remarkParse).parse(readme.content).children
    : [];
  const purpose =
    data.repository.description &&
    data.repository.description !== "No description provided."
      ? data.repository.description
      : purposeFromReadme(data.files);
  const documentedPurpose = readmeEvidence(
    readme,
    readmeNodes,
    /^(?:about(?: the project)?|overview|project overview|purpose|motivation|problem statement)$/i,
  );
  const features = readmeEvidence(
    readme,
    readmeNodes,
    /^(?:key |main |core )?(?:features|capabilities|highlights)$/i,
  );
  const documentedPipeline = readmeEvidence(
    readme,
    readmeNodes,
    /^(?:how (?:it|this) works|(?:data |processing |training |inference )?pipeline|workflow|architecture(?: overview)?|approach|methodology|evaluation|experiments)$/i,
  );
  const documentedApis = readmeEvidence(
    readme,
    readmeNodes,
    /^(?:apis?(?: and integrations| reference| usage| endpoints)?|integrations|public interface|command.line interface|cli)$/i,
  );
  const documentedDatasets = readmeEvidence(
    readme,
    readmeNodes,
    /^(?:(?:supported|available|benchmark|input) )?data(?:sets?| sources)?(?: and inputs)?$/i,
  );
  const documentedUsage = readmeEvidence(
    readme,
    readmeNodes,
    /^(?:getting started|installation|setup|prerequisites|usage|basic usage|how to use|quick ?start|examples?)$/i,
    true,
  );
  const seeReadme = readme ? `Source: ${sourceLink(data, readme.path)}.` : "";
  const observedFeatures = [
    ...(routes.size
      ? [
          `Exposes ${routes.size} HTTP ${routes.size === 1 ? "operation" : "operations"} for callers. See APIs and integrations for the detected methods and paths.`,
        ]
      : []),
    ...(services.size
      ? [
          `Calls ${[...services.keys()].map(markdown).join(", ")} as part of its application code.`,
        ]
      : []),
    ...(mlModels.size
      ? [
          "Uses existing model or tokenizer identifiers in the source. The pipeline describes where they enter the workflow.",
        ]
      : []),
  ];
  const tests = data.files.filter(({ path }) =>
    /(?:^|\/)(?:tests?|__tests__|specs?)(?:\/|_)|\.(?:test|spec)\./i.test(path),
  );
  const deployment = data.files.filter(({ path }) =>
    /(?:^|\/)(?:Dockerfile|docker-compose[^/]*|compose\.ya?ml|vercel\.json|DEPLOYMENT\.md)$|^\.github\/workflows\//i.test(
      path,
    ),
  );
  const filesAt = (files: SourceFile[]) =>
    files.map((file) => sourceLink(data, file.path)).join(", ");
  const graph = {
    nodes: [{ id: "repo", label: data.repository.fullName.slice(0, 80) }],
    edges: [] as { from: string; to: string; label?: "imports" }[],
  };
  const groups = [
    { id: "entry", label: "Entrypoints", files: entries },
    {
      id: "routes",
      label: "API and routing",
      files: source.filter((file) => routesPath.test(file.path)),
    },
    {
      id: "data",
      label: "Models and storage",
      files: source.filter((file) => dataPath.test(file.path)),
    },
    { id: "config", label: "Dependencies and configuration", files: manifests },
  ];
  for (const group of groups) {
    if (group.files.length === 0) continue;
    graph.nodes.push({
      id: group.id,
      label: `${group.label} · ${group.files.length} files`,
    });
    graph.edges.push({ from: "repo", to: group.id });
  }
  const folderNodes = new Map<string, string>();
  for (const [name, group] of modules
    .filter(([name]) => name !== "(root)")
    .sort(([, a], [, b]) => b.text - a.text)
    .slice(0, 12)) {
    const id = `folder${graph.nodes.length}`;
    folderNodes.set(name, id);
    graph.nodes.push({
      id,
      label: `${name.slice(0, 60)}/ · ${group.paths.length} entries`,
    });
    graph.edges.push({ from: "repo", to: id });
  }
  for (const link of imports) {
    const from = folderNodes.get(link.from);
    const to = folderNodes.get(link.to);
    if (from && to && graph.edges.length < 40)
      graph.edges.push({ from, to, label: "imports" });
  }
  const scripts = manifests.flatMap((file) => {
    if (!file.path.endsWith("package.json")) return [];
    try {
      const names = Object.keys(JSON.parse(file.content).scripts ?? {});
      return names.length
        ? [
            `- ${sourceLink(data, file.path)} defines ${names.map(markdown).join(", ")}. Run a task with \`npm run <task>\` from the manifest's directory.`,
          ]
        : [];
    } catch {
      return [];
    }
  });
  const sections = [
    `# ${markdown(data.repository.fullName)}`,
    `## Project overview\n\n${[
      purpose
        ? markdown(purpose)
        : "The repository metadata and root README do not provide a clear purpose statement. The sections below describe the behavior found in the source.",
      ...documentedPurpose.filter((paragraph) => paragraph !== purpose),
      ...(documentedPurpose.length ? [seeReadme] : []),
    ].join("\n\n")}`,
    ...(features.length || observedFeatures.length
      ? [
          `## Key features\n\n${[...features, ...(features.length ? [seeReadme] : []), ...observedFeatures.map((feature) => `- ${feature}`)].join("\n\n")}`,
        ]
      : []),
    ...(documentedDatasets.length
      ? [
          `## Datasets and inputs\n\n${[...documentedDatasets, seeReadme].join("\n\n")}`,
        ]
      : []),
    `## How the pipeline works\n\n${
      [
        ...documentedPipeline,
        ...(documentedPipeline.length ? [seeReadme] : []),
        ...(entries.length
          ? [
              `**Where execution starts.** Start with ${filesAt(entries.slice(0, 4))} to see what initializes when the project runs.`,
            ]
          : []),
        ...(walkthrough.length
          ? [
              "The inspected source shows these stages. Their exact order depends on the entry point or command.",
              ...walkthrough.map(
                ({ path, stage, text }) =>
                  `### ${stage}\n\n${text} See ${sourceLink(data, path)}.`,
              ),
            ]
          : []),
        ...(imports.length
          ? [
              "### Imports across top-level folders",
              imports
                .map(
                  ({ from, to, example }) =>
                    `- **${markdown(from)}/** uses code from **${markdown(to)}/**. See ${sourceLink(data, example)}.`,
                )
                .join("\n"),
            ]
          : []),
      ].join("\n\n") ||
      "The inspected source does not establish the order of operations. The usage examples or API entry points are the best place to start."
    }`,
    ...(routes.size || services.size || documentedApis.length
      ? [
          `## APIs and integrations\n\n${[
            ...documentedApis,
            ...(documentedApis.length ? [seeReadme] : []),
            ...(routes.size
              ? [
                  "### HTTP endpoints exposed by this project",
                  [...routes]
                    .map(
                      ([operation, path]) =>
                        `- \`${operation}\` is registered in ${sourceLink(data, path)}.`,
                    )
                    .join("\n"),
                ]
              : []),
            ...(services.size
              ? [
                  "### External services called by the code",
                  [...services]
                    .map(
                      ([host, path]) =>
                        `- **${markdown(host)}** receives an outbound request from ${sourceLink(data, path)}.`,
                    )
                    .join("\n"),
                ]
              : []),
          ].join("\n\n")}`,
        ]
      : []),
    ...(documentedUsage.length || scripts.length || configuration.size
      ? [
          `## Running the project and reading its results\n\n${[
            ...documentedUsage,
            ...(documentedUsage.length ? [seeReadme] : []),
            ...(scripts.length ? ["### Local tasks", scripts.join("\n")] : []),
            ...(configuration.size
              ? [
                  "### Configuration",
                  `The inspected source reads these environment variables: ${[
                    ...configuration,
                  ]
                    .sort()
                    .map((name) => `\`${name}\``)
                    .join(
                      ", ",
                    )}. The source snapshot does not include their values.`,
                ]
              : []),
          ].join("\n\n")}`,
        ]
      : []),
    ...(models.size || mlModels.size
      ? [
          `## Models and storage\n\n${[...models].join("\n")}${models.size && mlModels.size ? "\n\n" : ""}${mlModels.size ? "### Model identifiers referenced by source\n\n" + [...mlModels].join("\n") : ""}`,
        ]
      : []),
    ...(data.techStack.length || Object.keys(data.languages).length
      ? [
          `## Languages and tech stack\n\n${[
            ...(Object.keys(data.languages).length
              ? [
                  `The source snapshot contains ${Object.keys(data.languages).map(markdown).join(", ")}.`,
                ]
              : []),
            ...(data.techStack.length
              ? [
                  `The dependency manifests identify ${data.techStack.map(markdown).join(", ")}.`,
                ]
              : []),
          ].join("\n\n")}`,
        ]
      : []),
    ...(tests.length
      ? [
          `## Tests and verification\n\nThe following files contain automated checks. Read the test names and fixture setup to see which behavior the project expects and what each test treats as a failure.\n\n${tests.map((file) => `- ${sourceLink(data, file.path)}`).join("\n")}`,
        ]
      : []),
    ...(deployment.length
      ? [
          `## Build and deployment\n\nStart with the deployment files below to see which commands build the project, what environment the application runs in, and how automated checks run before a release.\n\n${deployment.map((file) => `- ${sourceLink(data, file.path)}`).join("\n")}`,
        ]
      : []),
  ];
  const readmeText = formatRepositoryGuide(
    sections[0],
    new Map(
      sections.slice(1).map((section) => {
        const divider = section.indexOf("\n\n");
        return [section.slice(3, divider), section.slice(divider + 2)];
      }),
    ),
  );
  return {
    readme: readmeText,
    documentationWords: guideWordCount(readmeText),
    architecture: graphToMermaid(graph),
    architectureTree,
    flows: imports.map(({ from, to, example }) => ({
      from: from + "/",
      to: to + "/",
      description:
        from +
        " imports code from " +
        to +
        ". See " +
        example +
        " for a source example.",
    })),
    coreFiles: data.coreFiles,
    generatedBy: null,
    reviewFindings: [],
  };
}

function readmeEvidence(
  readme: SourceFile | undefined,
  nodes: RootContent[],
  heading: RegExp,
  includeExamples = false,
) {
  if (!readme) return [];
  const result: string[] = [];
  let sectionDepth = 0;
  let sectionTitle: string | undefined;
  for (const node of nodes) {
    if (!node.position) continue;
    const content = readme.content
      .slice(node.position.start.offset, node.position.end.offset)
      .trim();
    if (node.type === "heading") {
      const title = node.children
        .map((child) => ("value" in child ? child.value : ""))
        .join("")
        .trim();
      if (sectionDepth && node.depth <= sectionDepth) sectionDepth = 0;
      if (!sectionDepth && !heading.test(title)) continue;
      sectionDepth ||= node.depth;
      sectionTitle = title;
    } else if (
      sectionDepth &&
      (node.type === "paragraph" ||
        node.type === "list" ||
        (includeExamples && node.type === "code"))
    ) {
      const text = content
        .replace(/!\[[^\]]*\](?:\([^)]+\)|\[[^\]]*\])/g, "")
        .trim();
      if (!text) continue;
      if (sectionTitle) result.push(`### ${markdown(sectionTitle)}`);
      sectionTitle = undefined;
      result.push(text);
    }
  }
  return result;
}
