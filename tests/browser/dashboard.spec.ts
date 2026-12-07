import { expect, test } from "@playwright/test";

test("analyzes a public repository, reopens its saved report and previews a file", async ({
  page,
}) => {
  const url = process.env.CODELENS_LIVE_REPOSITORY;
  test.skip(
    !url,
    "Set CODELENS_LIVE_REPOSITORY to run against the configured services.",
  );
  test.setTimeout(360_000);
  page.setDefaultTimeout(15_000);
  const name = new URL(url!).pathname.slice(1);
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto("/");
  await page
    .getByRole("textbox", { name: "Public GitHub repository URL" })
    .fill(url!);
  const accepted = page.waitForResponse(
    (r) =>
      new URL(r.url()).pathname === "/api/repositories" &&
      r.request().method() === "POST",
  );
  await page
    .getByRole("button", { name: "Analyze repository", exact: true })
    .click();
  const response = await accepted;
  expect(response.status()).toBe(202);
  const { id } = await response.json();
  try {
    const sidebar = page.getByRole("navigation", {
      name: "Saved repositories",
    });
    await expect(
      sidebar.getByRole("button", { name, exact: true }).first(),
    ).toBeVisible();
    const outcome = page
      .getByRole("status")
      .filter({ hasText: /Source snapshot ready|Analysis failed|Interrupted/ });
    await expect(outcome).toBeVisible({ timeout: 300_000 });
    expect(await outcome.textContent()).toBe("Source snapshot ready");
    const result = await (
      await page.request.get("/api/repositories/" + id)
    ).json();
    expect(result.status).toBe("ready");
    expect(result.data.indexedFiles).toBeGreaterThan(0);
    expect(result.data.repository.entries.length).toBe(
      result.data.repository.fileCount,
    );
    expect(result.data.assets.readme.length).toBeGreaterThan(300);
    console.log(
      JSON.stringify({
        repo: name,
        entries: result.data.repository.fileCount,
        inspected: result.data.indexedFiles,
        provider: result.data.assets.generatedBy,
        semanticIndex: result.data.namespace,
        warnings: result.data.warnings,
      }),
    );
    await page.reload();
    await sidebar.getByRole("button", { name, exact: true }).first().click();
    await page
      .getByRole("button", { name: "Architecture", exact: true })
      .click();
    const branches = page.getByRole("navigation", {
      name: "Architecture branches",
    });
    const diagram = page.getByRole("img", { name: `Architecture for ${name}` });
    await expect(branches.or(diagram)).toBeVisible();
    await page
      .getByRole("button", { name: "Documentation", exact: true })
      .click();
    await expect(
      page.locator("article").getByRole("heading").first(),
    ).toBeVisible();
    await page.getByRole("button", { name: /Code tour \d+/ }).click();
    await expect(
      page.getByRole("navigation", { name: "Repository file tree" }),
    ).toBeVisible();
    await expect(page.locator("pre").first()).toBeVisible({ timeout: 30000 });
    const refresh = page.waitForResponse(
      (r) =>
        new URL(r.url()).pathname === "/api/repositories" &&
        r.request().method() === "POST",
    );
    await page.getByRole("button", { name: "Reanalyze", exact: true }).click();
    const refreshed = await refresh;
    expect(refreshed.status()).toBe(202);
    expect((await refreshed.json()).id).toBe(id);
    await expect
      .poll(
        async () => {
          const current = await page.request.get(`/api/repositories/${id}`);
          return (await current.json()).status;
        },
        { timeout: 90_000, intervals: [1500, 2500] },
      )
      .toBe("ready");
    await expect(
      sidebar.getByRole("button", { name, exact: true }),
    ).toHaveCount(1);
    expect(errors).toEqual([]);
  } finally {
    expect(
      (await page.request.delete("/api/repositories/" + id)).ok(),
    ).toBeTruthy();
  }
});

test("analysis reconnects after a lost submission response and a temporary polling failure", async ({
  page,
}) => {
  const requests: string[] = [];
  let polls = 0;
  const repo = {
    id: "retry",
    name: "acme/service",
    url: "https://github.com/acme/service",
    stage: "Waiting to start",
    status: "queued",
    progress: 0,
    createdAt: 1,
  };
  await page.route("**/api/repositories", (route) => {
    if (route.request().method() === "POST") {
      requests.push(route.request().postDataJSON().requestId);
      if (requests.length === 1) return route.abort("connectionreset");
      return route.fulfill({ status: 202, json: repo });
    }
    return route.fulfill({
      json: { repositories: requests.length ? [repo] : [] },
    });
  });
  await page.route("**/api/repositories/retry", (route) => {
    if (++polls === 1)
      return route.fulfill({
        status: 503,
        json: { error: "Temporarily unavailable" },
      });
    return route.fulfill({
      json: {
        ...repo,
        status: "ready",
        progress: 100,
        stage: "Source snapshot ready",
        data: null,
      },
    });
  });
  await page.goto("/");
  await page
    .getByRole("textbox", { name: "Public GitHub repository URL" })
    .fill(repo.url);
  await page
    .getByRole("button", { name: "Analyze repository", exact: true })
    .click();
  await expect(
    page.getByText("Source snapshot ready", { exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await expect(
    page
      .getByRole("navigation", { name: "Saved repositories" })
      .getByRole("button", { name: repo.name, exact: true }),
  ).toHaveCount(1);
  expect(requests).toHaveLength(2);
  expect(requests[0]).toMatch(/^[a-f0-9-]{36}$/);
  expect(requests[1]).toBe(requests[0]);
  expect(polls).toBe(2);
});

test("dashboard hydrates, reloads and opens client features without runtime errors", async ({
  page,
}) => {
  const errors: string[] = [];
  await page.route("**/api/repositories", (route) =>
    route.fulfill({ json: { repositories: [] } }),
  );
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });

  for (let attempt = 0; attempt < 2; attempt++) {
    await page.goto("/");
    await expect(
      page.getByRole("heading", { name: "Analyze a repository" }),
    ).toBeVisible();
    await expect(
      page.getByRole("textbox", { name: "Public GitHub repository URL" }),
    ).toBeVisible();
    await expect(
      page.getByRole("navigation", { name: "Repository views" }),
    ).toHaveCount(0);
    await expect(page.getByText("acme/storefront")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Ask CodeLens" }),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "All repositories" }).click();
    await expect(
      page.getByText("Your saved reports will appear here", { exact: false }),
    ).toBeVisible();
  }

  expect(errors).toEqual([]);
});

test("sidebar shows three recent reports and searches across saved repositories", async ({
  page,
}) => {
  const repositories = ["delta", "charlie", "bravo", "alpha"].map(
    (name, index) => ({
      id: name,
      name: `acme/${name}`,
      url: `https://github.com/acme/${name}`,
      status: "ready",
      progress: 100,
      stage: "Ready",
      createdAt: 4 - index,
    }),
  );
  await page.route("**/api/repositories", (route) =>
    route.fulfill({ json: { repositories } }),
  );
  await page.route("**/api/repositories/search?*", (route) => {
    expect(new URL(route.request().url()).searchParams.get("q")).toBe(
      "release guide",
    );
    return route.fulfill({
      json: {
        hits: [
          {
            repositoryId: "alpha",
            repositoryName: "acme/alpha",
            title: "Documentation",
            section: "documentation",
          },
        ],
      },
    });
  });
  await page.route("**/api/repositories/alpha", (route) =>
    route.fulfill({ json: { ...repositories[3], data: null } }),
  );
  await page.goto("/");
  const sidebar = page.getByRole("navigation", { name: "Saved repositories" });
  await expect(sidebar.getByRole("button", { name: /^acme\// })).toHaveText([
    "acme/delta",
    "acme/charlie",
    "acme/bravo",
  ]);
  await sidebar.getByRole("button", { name: "Load all repositories" }).click();
  await expect(
    page.getByRole("main").getByText("acme/alpha", { exact: true }),
  ).toBeVisible();
  await expect(page.getByText("Developed with Thanay B")).toBeVisible();
  await expect(page.getByText("BETA", { exact: true })).toHaveCount(0);
  await page
    .getByRole("navigation", { name: "Main navigation" })
    .getByRole("button", { name: "Search" })
    .click();
  await page
    .getByRole("textbox", { name: "Search workspace" })
    .fill("release guide");
  await page.getByRole("button", { name: "Documentation acme/alpha" }).click();
  await expect(
    page.getByRole("heading", { name: "Documentation", exact: true }),
  ).toBeVisible();
});

test("repository views expand nested architecture, highlight source, and remove deleted history", async ({
  page,
}) => {
  const sha = "a".repeat(40);
  const url = "https://github.com/acme/service";
  const repo = {
    id: "service",
    url,
    name: "acme/service",
    status: "ready",
    progress: 100,
    stage: "Ready",
    createdAt: 1,
  };
  let deleted = false;
  let historyUnavailable = true;
  await page.route("**/api/repositories**", async (route) => {
    const request = route.request();
    const target = new URL(request.url());
    if (request.method() === "DELETE" && target.pathname.endsWith("/service")) {
      deleted = true;
      return route.fulfill({ json: { deleted: true } });
    }
    if (target.pathname.endsWith("/file")) {
      expect(target.searchParams.get("path")).toBe("src/api/main.py");
      return route.fulfill({
        json: {
          path: "src/api/main.py",
          content:
            "from fastapi import FastAPI\napp = FastAPI()\ndef handler(value: int) -> str:\n    return 'example'",
          language: "python",
          lines: 4,
        },
      });
    }
    if (target.pathname.endsWith("/service")) {
      return route.fulfill({
        json: {
          ...repo,
          data: {
            repository: {
              url,
              fileCount: 2,
              truncated: false,
              paths: ["src/api/main.py", "assets/logo.png"],
              entries: [
                { path: "src/api/main.py", kind: "file", preview: "text" },
                { path: "assets/logo.png", kind: "file", preview: "binary" },
              ],
            },
            commitSha: sha,
            files: [],
            coreFiles: [],
            languages: { typescript: 1 },
            indexedFiles: 1,
            techStack: [],
            findings: [],
            healthScore: 100,
            warnings: [],
            assets: {
              readme:
                "# Service internals\n\nThis service exposes an HTTP endpoint.",
              architecture: "flowchart LR\n  a[HTTP] --> b[Handler]",
              architectureTree: [
                {
                  id: "backend",
                  title: "Application server",
                  description:
                    "Receives requests and passes them to API handlers.",
                  paths: [],
                  children: [
                    {
                      id: "api",
                      title: "HTTP routes",
                      description:
                        "Routes map URLs to the operations the application supports.",
                      paths: [],
                      children: [
                        {
                          id: "handler",
                          title: "Request handler",
                          description:
                            "Validates the input and returns a response.",
                          paths: ["src/api/main.py"],
                          children: [],
                        },
                      ],
                    },
                  ],
                },
              ],
              generatedBy: null,
              coreFiles: [],
            },
          },
        },
      });
    }
    if (historyUnavailable)
      return route.fulfill({
        status: 503,
        json: { error: "History service unavailable." },
      });
    return route.fulfill({ json: { repositories: deleted ? [] : [repo] } });
  });
  await page.goto("/");
  const workspace = page.getByRole("navigation", { name: "Main navigation" });
  await expect(workspace.getByRole("button")).toHaveText([
    "Home",
    "Search",
    "All repositories",
  ]);
  await expect(
    page.getByRole("button", { name: /acme\/service ready/ }),
  ).toHaveCount(0);
  await workspace.getByRole("button", { name: "All repositories" }).click();
  await expect(
    page.getByRole("alert").filter({ hasText: "History service unavailable." }),
  ).toBeVisible();
  historyUnavailable = false;
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  const sidebar = page.getByRole("navigation", { name: "Saved repositories" });
  await expect(
    page.getByRole("button", { name: /acme\/service ready/ }),
  ).toBeVisible();
  await workspace.getByRole("button", { name: "Home" }).click();
  await sidebar
    .getByRole("button", { name: "acme/service", exact: true })
    .click();
  await workspace.getByRole("button", { name: "Search" }).click();
  const search = page.getByRole("textbox", { name: "Search workspace" });
  await search.fill("main.py");
  await page.getByRole("button", { name: "main.py src/api/main.py" }).click();
  await expect(
    page.getByRole("button", { name: "Copy file code" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Architecture", exact: true }).click();
  await expect(
    page.getByText("Click a node to expand", { exact: false }),
  ).toBeVisible();
  const branches = page.getByRole("navigation", {
    name: "Architecture branches",
  });
  await expect(
    branches.getByRole("button", { name: "HTTP routes" }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Zoom in" }).click();
  await expect(page.getByRole("button", { name: "Reset zoom" })).toHaveText(
    "110%",
  );
  await page.getByRole("button", { name: "Zoom out" }).click();
  await branches.getByRole("button", { name: "Application server" }).click();
  await branches.getByRole("button", { name: "HTTP routes" }).click();
  await branches.getByRole("button", { name: "Request handler" }).click();
  await expect(
    page.getByText("Validates the input and returns a response."),
  ).toBeVisible();
  await page.getByRole("button", { name: "src/api/main.py" }).click();
  await expect(
    page.getByRole("button", { name: "Copy file code" }),
  ).toBeVisible();
  await expect(page.locator("pre")).toContainText("return");
  await expect(
    page.locator("pre span").filter({ hasText: /^return$/ }),
  ).toHaveCSS("color", "rgb(197, 134, 192)");
  await page
    .getByRole("button", { name: "Documentation", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Service internals" }),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Deploy guide" })).toHaveCount(
    0,
  );
  await expect(
    page.getByText(/Code health|Inspection score|Signals to investigate/),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Code tour 2" }).click();
  const tree = page.getByRole("navigation", { name: "Repository file tree" });
  await expect(
    page.getByRole("button", { name: "Copy file code" }),
  ).toBeVisible();
  await tree.getByText("assets", { exact: true }).click();
  await tree.getByRole("button", { name: "logo.png" }).click();
  await expect(
    page.getByText("This file has no UTF-8 text preview."),
  ).toBeVisible();
  await workspace.getByRole("button", { name: "Home" }).click();
  await expect(
    page.getByRole("heading", { name: "Analyze a repository" }),
  ).toBeVisible();
  await workspace.getByRole("button", { name: "All repositories" }).click();
  await page
    .getByRole("button", { name: "Delete acme/service from history" })
    .click();
  await page
    .getByRole("button", { name: "Delete from history", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(deleted).toBe(true);
  await expect(
    sidebar.getByRole("button", { name: "acme/service", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await workspace.getByRole("button", { name: "All repositories" }).click();
  await expect(
    page.getByText("Your saved reports will appear here", { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Delete acme/service from history" }),
  ).toHaveCount(0);
});
