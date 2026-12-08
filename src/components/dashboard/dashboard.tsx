"use client";

import dynamic from "next/dynamic";
import { UserButton } from "@clerk/react";
import { AnimatePresence, motion, MotionConfig } from "framer-motion";
import {
  ArrowDownToLine,
  ArrowRight,
  Boxes,
  Braces,
  Check,
  CircleAlert,
  ChevronRight,
  Code2,
  FileCode2,
  FileText,
  GitBranch,
  Home,
  Layers3,
  LayoutDashboard,
  LoaderCircle,
  Menu,
  Network,
  Plus,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  X,
  type LucideIcon,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Spotlight } from "@/components/ui/spotlight";
import { Github } from "@/components/ui/github-icon";
import { cn, downloadText } from "@/lib/utils";
import { minimumGuideWords } from "@/lib/types";
import type {
  RepositoryData,
  RepositoryEntry,
  RepositorySummary,
  ServiceConfiguration,
  Section,
  WorkspaceSearchHit,
} from "@/lib/types";
import { ChatDrawer } from "./chat-drawer";
import { ArchitectureExplorer } from "./architecture-explorer";
import { CodeTour } from "./code-tour";
import { Markdown } from "./markdown";
import { CommandPalette } from "@/components/ui/command-palette";

const ArchitectureMap = dynamic(() => import("./architecture-map"), {
  ssr: false,
  loading: () => (
    <div className="diagram-grid flex min-h-64 items-center justify-center gap-2 text-xs text-zinc-500">
      <LoaderCircle className="size-4 animate-spin" />
      Loading diagram…
    </div>
  ),
});
type View = "mobile" | "delete" | null;
type Detail = RepositorySummary & { data: RepositoryData | null };
const navigation: { id: Section; title: string; icon: LucideIcon }[] = [
  { id: "overview", title: "Overview", icon: LayoutDashboard },
  { id: "architecture", title: "Architecture", icon: Network },
  { id: "documentation", title: "Documentation", icon: FileText },
  { id: "tour", title: "Code tour", icon: Braces },
];
const defaults: ServiceConfiguration = {
  clerk: false,
  gemini: false,
  groq: false,
  pinecone: false,
  local: true,
  database: "sqlite",
};

function Logo() {
  return (
    <span className="flex items-center gap-2.5">
      <span className="logo-mark">
        <Code2 size={21} />
      </span>
      <span className="text-[21px] font-semibold tracking-[-0.9px]">
        Code<span className="text-violet-300">Lens</span>
      </span>
    </span>
  );
}
function Panel({
  title,
  icon: Icon,
  action,
  children,
  className,
}: {
  title: string;
  icon: LucideIcon;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("panel overflow-hidden", className)}>
      <div className="panel-heading">
        <div className="flex items-center gap-2.5">
          <Icon className="size-4 text-zinc-400" />
          <h2>{title}</h2>
        </div>
        {action}
      </div>
      {children}
    </section>
  );
}
function Empty({ title, text }: { title: string; text: string }) {
  return (
    <div className="flex min-h-60 flex-col items-center justify-center p-8 text-center">
      <Sparkles className="mb-4 size-7 text-violet-400/60" />
      <h3 className="text-sm text-zinc-200">{title}</h3>
      <p className="mt-2 max-w-md text-xs leading-6 text-zinc-500">{text}</p>
    </div>
  );
}
class RequestError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
  }
}

async function jsonFetch(url: string, init?: RequestInit) {
  const timeout = AbortSignal.timeout(30_000);
  const signal = init?.signal
    ? AbortSignal.any([init.signal, timeout])
    : timeout;
  let response: Response, data;
  try {
    response = await fetch(url, { ...init, signal });
    data = await response.json();
  } catch (error) {
    if (init?.signal?.aborted) throw error;
    throw new RequestError(
      timeout.aborted
        ? "The request timed out. Try again."
        : "The connection was interrupted. Try again.",
      true,
    );
  }
  if (!response.ok)
    throw new RequestError(
      data?.error || "The request could not finish.",
      response.status >= 500,
    );
  if (data === null)
    throw new Error("The server returned an unreadable response.");
  return data;
}

export function Dashboard({ clerkEnabled }: { clerkEnabled: boolean }) {
  const [section, setSection] = useState<Section>("overview"),
    [view, setView] = useState<View>(null);
  const [config, setConfig] = useState(defaults),
    [history, setHistory] = useState<RepositorySummary[]>([]);
  const [selected, setSelected] = useState<string | null>(null),
    [active, setActive] = useState<Detail | null>(null);
  const [repoUrl, setRepoUrl] = useState(""),
    [loading, setLoading] = useState(false),
    [error, setError] = useState("");
  const [chat, setChat] = useState(false),
    [tourPath, setTourPath] = useState<string>(),
    [cmdPaletteOpen, setCmdPaletteOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<RepositorySummary | null>(
    null,
  );
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState("");
  const [library, setLibrary] = useState(false);
  const [historyStatus, setHistoryStatus] = useState<
    "loading" | "ready" | "error"
  >("loading");
  const [historyError, setHistoryError] = useState("");
  const [historyRevision, setHistoryRevision] = useState(0);
  const [reportError, setReportError] = useState("");
  const [pdfError, setPdfError] = useState("");
  const [pdfDownloading, setPdfDownloading] = useState(false);
  const [revision, setRevision] = useState(0);
  const submission = useRef<{ url: string; requestId: string } | null>(null);
  const reports = useRef(new Map<string, Detail>());

  const refreshHistory = useCallback(() => {
    setHistoryStatus("loading");
    setHistoryRevision((value) => value + 1);
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    jsonFetch("/api/workspace", { signal: controller.signal })
      .then(setConfig)
      .catch(() => undefined);
    return () => controller.abort();
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    jsonFetch("/api/repositories", { signal: controller.signal })
      .then(({ repositories }) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(repositories))
          throw new Error("The server returned an invalid repository list.");
        setHistory(repositories);
        setHistoryStatus("ready");
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setHistoryError(err.message);
        setHistoryStatus("error");
      });
    return () => controller.abort();
  }, [historyRevision]);
  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    let failures = 0;
    const poll = async () => {
      try {
        const repo: Detail = await jsonFetch(`/api/repositories/${selected}`, {
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        setReportError("");
        failures = 0;
        setActive(repo);
        if (repo.status === "processing" || repo.status === "queued") {
          timer = setTimeout(poll, 1500);
        } else {
          reports.current.delete(repo.id);
          reports.current.set(repo.id, repo);
          if (reports.current.size > 8)
            reports.current.delete(reports.current.keys().next().value!);
          const { data: _data, ...entry } = repo;
          setHistory((items) =>
            items.map((item) => (item.id === entry.id ? entry : item)),
          );
        }
      } catch (err) {
        if (controller.signal.aborted) return;
        if (err instanceof RequestError && err.retryable && failures < 2) {
          failures++;
          timer = setTimeout(poll, 1500 * failures);
        } else setReportError((err as Error).message);
      }
    };
    poll();
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [selected, revision]);
  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key === "k") {
        event.preventDefault();
        setCmdPaletteOpen((v) => !v);
      }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, []);

  function select(
    id: string | null,
    nextSection: Section = "overview",
    path?: string,
  ) {
    if (id !== selected)
      setActive(id ? (reports.current.get(id) ?? null) : null);
    setSelected(id);
    setView(null);
    setError("");
    setReportError("");
    setPdfError("");
    setSection(nextSection);
    setTourPath(path);
  }
  function navigate(id: Section) {
    setSection(id);
    setView(null);
  }
  function home(showLibrary = false) {
    setLibrary(showLibrary);
    select(null);
    setChat(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  async function analyze(url: string) {
    if (loading) return;
    setLoading(true);
    setError("");
    try {
      if (submission.current?.url !== url)
        submission.current = { url, requestId: crypto.randomUUID() };
      const start = (): Promise<RepositorySummary> =>
        jsonFetch("/api/repositories", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(submission.current),
        });
      const repo = await start().catch((err) => {
        if (err instanceof RequestError && err.retryable) return start();
        throw err;
      });
      submission.current = null;
      reports.current.delete(repo.id);
      setHistory((items) => [
        repo,
        ...items.filter((item) => item.id !== repo.id),
      ]);
      const previous = active?.id === repo.id ? active.data : null;
      select(repo.id);
      setActive({ ...repo, data: previous });
      setRevision((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }
  async function deleteRepository() {
    if (!deleteTarget || deleting) return;
    const id = deleteTarget.id;
    setDeleting(true);
    setDeleteError("");
    try {
      await jsonFetch(`/api/repositories/${id}`, { method: "DELETE" });
      reports.current.delete(id);
      if (selected === id) home();
      setHistory((items) => items.filter((item) => item.id !== id));
      setDeleteTarget(null);
      setView(null);
      setHistoryRevision((value) => value + 1);
    } catch (err) {
      setDeleteError((err as Error).message);
    } finally {
      setDeleting(false);
    }
  }
  async function cancel() {
    if (!selected) return;
    setReportError("");
    try {
      await jsonFetch(`/api/repositories/${selected}/cancel`, {
        method: "POST",
      });
      setRevision((value) => value + 1);
    } catch (err) {
      setError((err as Error).message);
    }
  }
  const data = active?.data;
  const assets = data?.assets;
  const name =
    active?.name ||
    history.find((item) => item.id === selected)?.name ||
    "Loading repository";
  const coreFiles = assets?.coreFiles || data?.coreFiles || [];
  const diagram = assets?.architecture;
  const readme = assets?.readme;
  const treeEntries =
    data?.repository.entries ??
    [
      ...new Set([
        ...(data?.repository.paths ?? []),
        ...(data?.files.map((file) => file.path) ?? []),
      ]),
    ].map((path): RepositoryEntry => ({
      path,
      kind: "file",
      preview: data?.files.some((file) => file.path === path)
        ? "text"
        : undefined,
    }));
  const inspectedLines = Object.values(data?.languages || {}).reduce(
    (total, lines) => total + lines,
    0,
  );
  const languages = Object.entries(data?.languages ?? {})
    .sort((a, b) => b[1] - a[1])
    .map(([language]) => language);
  const busy = Boolean(
    active && ["queued", "processing"].includes(active.status),
  );
  const techStack = data?.techStack ?? [];
  const chatReady = Boolean(
    data?.indexedFiles &&
    (config.gemini || config.groq) &&
    active?.status !== "cancelled",
  );

  async function downloadPdf() {
    if (!readme || pdfDownloading) return;
    setPdfDownloading(true);
    setPdfError("");
    try {
      const { downloadDocumentationPdf } =
        await import("@/lib/documentation-pdf");
      await downloadDocumentationPdf(name, readme, data?.commitSha);
    } catch {
      setPdfError("The PDF could not be downloaded. Please try again.");
    } finally {
      setPdfDownloading(false);
    }
  }

  function openSource(path: string) {
    setTourPath(path);
    navigate("tour");
  }

  function openSearchHit(hit: WorkspaceSearchHit) {
    select(hit.repositoryId, hit.section, hit.path);
    setChat(Boolean(hit.openChat));
  }

  const sidebar = (
    <div className="relative flex h-full flex-col">
      <div className="px-5 pb-7 pt-7">
        <Logo />
      </div>
      <nav className="space-y-1 px-3" aria-label="Main navigation">
        <button
          onClick={() => home()}
          aria-current={!selected && !library ? "page" : undefined}
          className={cn("nav-item", !selected && !library && "nav-item-active")}
        >
          <Home size={17} />
          Home
        </button>
        <button
          onClick={() => {
            setView(null);
            setCmdPaletteOpen(true);
          }}
          className="nav-item"
        >
          <Search size={17} /> Search
        </button>
        <button
          onClick={() => home(true)}
          aria-current={library || selected ? "page" : undefined}
          className={cn("nav-item", (library || selected) && "nav-item-active")}
        >
          <Layers3 size={17} /> All repositories
        </button>
      </nav>
      <nav className="mt-6 space-y-1 px-3 pb-4" aria-label="Saved repositories">
        <div className="flex items-center justify-between px-3 pb-1">
          <h2 className="text-xs font-medium text-zinc-400">
            Saved repositories
          </h2>
          {history.length > 3 && (
            <button
              onClick={() => home(true)}
              className="text-xs text-violet-400 hover:text-violet-300 font-medium"
              aria-label="Load all repositories"
            >
              Load all {history.length}
            </button>
          )}
        </div>
        {history.slice(0, 3).map((repo) => (
          <div key={repo.id} className="flex min-w-0 items-center gap-1">
            <button
              onClick={() => select(repo.id)}
              aria-current={selected === repo.id ? "page" : undefined}
              className={cn(
                "nav-item min-w-0 flex-1",
                selected === repo.id && "nav-item-active",
              )}
            >
              <Github size={15} className="shrink-0" />
              <span className="truncate" title={repo.name}>
                {repo.name}
              </span>
            </button>
            <button
              type="button"
              className="shrink-0 rounded-md p-2 text-zinc-500 hover:bg-white/5 hover:text-rose-300"
              aria-label={`Delete ${repo.name} from recent repositories`}
              onClick={() => {
                setDeleteTarget(repo);
                setDeleteError("");
                setView("delete");
              }}
            >
              <Trash2 size={14} />
            </button>
          </div>
        ))}
        {history.length === 0 && historyStatus !== "error" && (
          <p className="px-3 py-1 text-xs text-zinc-500">
            {historyStatus === "loading"
              ? "Loading repositories…"
              : "No saved reports yet."}
          </p>
        )}
        {historyStatus === "error" && (!library || selected) && (
          <button className="nav-item" onClick={refreshHistory}>
            <RefreshCw size={14} /> Retry loading repositories
          </button>
        )}
      </nav>
      <div className="mt-auto border-t border-white/5 px-3 py-4">
        <p className="text-center text-[11px] text-zinc-400">
          Developed with Thanay B
        </p>
      </div>
    </div>
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="app-shell">
        <a href="#main-content" className="skip-link">
          Skip to content
        </a>
        <aside className="sidebar hidden lg:flex">{sidebar}</aside>
        <div className="main-shell">
          <header className="topbar">
            <Button
              variant="ghost"
              size="icon"
              className="lg:hidden"
              aria-label="Open navigation"
              onClick={() => setView("mobile")}
            >
              <Menu />
            </Button>
            <div className="flex min-w-0 items-center gap-2.5 text-xs">
              <span className="text-zinc-400">
                {library || selected ? "All repositories" : "Home"}
              </span>
              {selected && (
                <>
                  <ChevronRight size={13} className="text-zinc-700" />
                  <Github size={15} className="shrink-0 text-zinc-500" />
                  <span className="truncate text-zinc-300">{name}</span>
                </>
              )}
            </div>
            {clerkEnabled && (
              <div className="ml-auto">
                <UserButton />
              </div>
            )}
          </header>
          <main id="main-content" className="dashboard-content">
            {!library && !selected && (
              <motion.section
                initial={{ opacity: 0, y: 10 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.4 }}
                className="welcome-hero"
              >
                <Spotlight className="-right-[20%] -top-[150%]" />
                <div className="hero-grid" aria-hidden="true" />
                <div className="relative z-10 max-w-[700px]">
                  <h1 className="text-[clamp(25px,3.1vw,40px)] font-semibold leading-[1.2] tracking-[-1.5px]">
                    Analyze a repository
                  </h1>
                  <p className="mt-3 text-[13px] leading-6 text-zinc-400">
                    Paste a public GitHub URL to explore its architecture,
                    documentation, and source files.
                  </p>
                  <form
                    onSubmit={(event: FormEvent) => {
                      event.preventDefault();
                      analyze(repoUrl);
                    }}
                    className="repo-input-wrap mt-6"
                  >
                    <Github size={19} className="ml-4 shrink-0 text-zinc-500" />
                    <input
                      type="url"
                      required
                      maxLength={300}
                      value={repoUrl}
                      onChange={(event) => setRepoUrl(event.target.value)}
                      placeholder="Paste a public GitHub repository URL…"
                      aria-label="Public GitHub repository URL"
                      className="h-12 min-w-0 flex-1 bg-transparent px-3 text-xs text-zinc-200 outline-none placeholder:text-zinc-600"
                    />
                    <Button
                      type="submit"
                      aria-label="Analyze repository"
                      disabled={loading || !repoUrl.trim()}
                      className="mr-1.5 h-9 px-3.5 text-xs"
                    >
                      {loading ? (
                        <LoaderCircle className="animate-spin" />
                      ) : (
                        <Sparkles className="!size-3.5" />
                      )}
                      <span className="hidden sm:inline">
                        {loading ? "Starting…" : "Analyze repository"}
                      </span>
                      <ArrowRight className="!size-3.5 sm:hidden" />
                    </Button>
                  </form>
                </div>
                <div
                  className="orbital-illustration hidden xl:block"
                  aria-hidden="true"
                >
                  <div className="orbit orbit-one" />
                  <div className="orbit orbit-two" />
                  <div className="orbit orbit-three" />
                  <div className="orbit-center">
                    <Code2 size={39} strokeWidth={1.4} />
                  </div>
                  <span className="orbit-node node-a">
                    <Braces size={15} />
                  </span>
                  <span className="orbit-node node-b">
                    <Layers3 size={14} />
                  </span>
                  <span className="orbit-node node-c">
                    <GitBranch size={13} />
                  </span>
                  <span className="orbit-spark spark-a" />
                  <span className="orbit-spark spark-b" />
                </div>
              </motion.section>
            )}
            {library && !selected && (
              <section className="panel p-5">
                <h1 className="mb-4 text-xl font-semibold">All repositories</h1>
                {historyStatus === "error" && (
                  <div className="mb-3 flex flex-wrap items-center gap-3">
                    <p role="alert" className="text-sm text-rose-200">
                      Could not load saved repositories. {historyError}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={refreshHistory}
                    >
                      Retry
                    </Button>
                  </div>
                )}
                {!history.length && historyStatus !== "error" && (
                  <p role="status" className="text-sm text-zinc-400">
                    {historyStatus === "ready"
                      ? "Your saved reports will appear here after you analyze a repository."
                      : "Loading repositories…"}
                  </p>
                )}
                {history.map((repo) => (
                  <div
                    key={repo.id}
                    className={cn(
                      "flex items-center rounded-lg text-zinc-500 transition hover:bg-white/5",
                      selected === repo.id &&
                        "bg-violet-500/10 text-violet-200",
                    )}
                  >
                    <button
                      onClick={() => select(repo.id)}
                      aria-current={selected === repo.id ? "true" : undefined}
                      className="flex min-w-0 flex-1 items-center gap-2.5 px-3 py-2.5 text-left"
                    >
                      <Github size={14} className="shrink-0" />
                      <span className="min-w-0">
                        <span className="block truncate text-sm text-zinc-200">
                          {repo.name}
                        </span>
                        <span className="mt-1 block text-xs text-zinc-500">
                          {repo.status} ·{" "}
                          {new Date(repo.createdAt).toLocaleDateString()}
                        </span>
                      </span>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="mr-1 !size-7 shrink-0 hover:text-rose-300"
                      aria-label={`Delete ${repo.name} from history`}
                      onClick={() => {
                        setDeleteTarget(repo);
                        setDeleteError("");
                        setView("delete");
                      }}
                    >
                      <Trash2 className="!size-3.5" />
                    </Button>
                  </div>
                ))}
              </section>
            )}
            {error && (
              <div
                role="alert"
                className="mt-4 flex items-start justify-between gap-4 rounded-xl border border-rose-300/15 bg-rose-300/5 p-4 text-xs leading-5 text-rose-200"
              >
                <span>{error}</span>
                <button aria-label="Dismiss error" onClick={() => setError("")}>
                  <X size={14} />
                </button>
              </div>
            )}
            {selected && (
              <>
                <div className="mb-5 mt-8 flex flex-wrap items-center justify-between gap-4">
                  <div>
                    <div className="mb-1.5 flex items-center gap-2 text-[10px] text-zinc-600">
                      <span className="size-1.5 rounded-full bg-emerald-400/80" />
                      YOUR SOURCE SNAPSHOT
                      <span className="px-1 text-zinc-700">/</span>
                      <span className="font-mono">
                        {data?.commitSha.slice(0, 7) ||
                          active?.status ||
                          "Loading"}
                      </span>
                    </div>
                    <h2 className="text-xl font-semibold tracking-[-0.6px]">
                      {section === "overview"
                        ? "Repository overview"
                        : navigation.find((item) => item.id === section)?.title}
                    </h2>
                  </div>
                  <div className="flex items-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!active || loading || busy}
                      onClick={() => analyze(active?.url || "")}
                    >
                      <RefreshCw className="!size-3.5" />
                      Reanalyze
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={!readme || pdfDownloading}
                      onClick={() => void downloadPdf()}
                    >
                      {pdfDownloading ? (
                        <LoaderCircle className="!size-3.5 animate-spin" />
                      ) : (
                        <ArrowDownToLine className="!size-3.5" />
                      )}
                      {pdfDownloading ? "Preparing PDF…" : "Download PDF"}
                    </Button>
                  </div>
                </div>
                {pdfError && (
                  <p role="alert" className="mb-4 text-sm text-rose-200">
                    {pdfError}
                  </p>
                )}
                {reportError && (
                  <div className="mb-4 flex flex-wrap items-center gap-3">
                    <p role="alert" className="text-sm text-rose-200">
                      Could not load this report. {reportError}
                    </p>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setReportError("");
                        setRevision((value) => value + 1);
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                )}
                {active && (
                  <div className="panel mb-5 px-5 py-4">
                    <div className="flex items-center gap-3">
                      {busy ? (
                        <LoaderCircle className="size-4 animate-spin text-violet-400" />
                      ) : active.status === "ready" ? (
                        <Check className="size-4 text-emerald-400" />
                      ) : (
                        <CircleAlert className="size-4 text-amber-300" />
                      )}
                      <span
                        role="status"
                        className="flex-1 text-xs text-zinc-300"
                      >
                        {active.stage}
                      </span>
                      <span className="font-mono text-[10px] text-zinc-500">
                        {active.progress}%
                      </span>
                      {busy && (
                        <Button variant="ghost" size="sm" onClick={cancel}>
                          Cancel
                        </Button>
                      )}
                    </div>
                    <div
                      role="progressbar"
                      aria-label="Repository analysis progress"
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-valuenow={active.progress}
                      className="mt-3 h-1 overflow-hidden rounded bg-white/5"
                    >
                      <motion.div
                        animate={{ width: `${active.progress}%` }}
                        className="h-full rounded bg-gradient-to-r from-violet-500 to-cyan-400"
                      />
                    </div>
                    {active.error && (
                      <p role="alert" className="mt-3 text-xs text-rose-300">
                        {active.error}
                      </p>
                    )}
                    {data?.warnings.map((warning) => (
                      <p
                        key={warning}
                        className="mt-2 text-[11px] leading-5 text-zinc-500"
                      >
                        {warning}
                      </p>
                    ))}
                  </div>
                )}
                <nav aria-label="Repository views" className="repo-tabs">
                  {navigation.map(({ id, title, icon: Icon }) => (
                    <button
                      key={id}
                      onClick={() => navigate(id)}
                      aria-current={section === id ? "page" : undefined}
                      className={cn(
                        "repo-tab",
                        section === id && "repo-tab-active",
                      )}
                    >
                      <Icon size={14} />
                      {title}
                      {id === "tour" && (
                        <span className="rounded bg-white/5 px-1.5 py-0.5 text-[9px] text-zinc-500">
                          {treeEntries.length}
                        </span>
                      )}
                      {section === id && (
                        <motion.span
                          layoutId="active-tab"
                          className="absolute inset-x-0 -bottom-px h-0.5 rounded-full bg-violet-400"
                        />
                      )}
                    </button>
                  ))}
                </nav>
                <AnimatePresence mode="wait" initial={false}>
                  <motion.div
                    key={`${section}:${selected}`}
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.18 }}
                    className="mt-6"
                  >
                    {!data ? (
                      reportError ? null : (
                        <Empty
                          title={
                            busy
                              ? "Bringing your codebase into focus…"
                              : active?.status === "failed"
                                ? "This analysis needs another try."
                                : active?.status === "cancelled"
                                  ? "Analysis cancelled."
                                  : "Loading your repository…"
                          }
                          text={
                            active?.error ||
                            "The repository views will appear as source analysis progresses."
                          }
                        />
                      )
                    ) : (
                      <>
                        {section === "overview" && (
                          <>
                            <div className="mb-5 grid grid-cols-2 gap-3 xl:grid-cols-3">
                              {[
                                {
                                  icon: FileCode2,
                                  label: "Text files inspected",
                                  value: data.indexedFiles.toLocaleString(),
                                  note:
                                    "of " +
                                    data.repository.fileCount +
                                    " committed entries",
                                  color: "violet",
                                },
                                {
                                  icon: Code2,
                                  label: "Inspected lines",
                                  value: inspectedLines.toLocaleString(),
                                  note: "Within the source snapshot",
                                  color: "cyan",
                                },
                                {
                                  icon: Layers3,
                                  label: "Languages",
                                  value: String(languages.length),
                                  note:
                                    languages.join(", ") || "No text detected",
                                  color: "pink",
                                },
                              ].map(
                                ({ icon: Icon, label, value, note, color }) => (
                                  <div className="stat-card" key={label}>
                                    <div className="flex items-center justify-between gap-2">
                                      <span className="text-[11px] text-zinc-500">
                                        {label}
                                      </span>
                                      <span
                                        className={`stat-icon stat-${color}`}
                                      >
                                        <Icon size={15} />
                                      </span>
                                    </div>
                                    <div className="mt-3.5 text-[29px] font-semibold leading-none tracking-[-1px]">
                                      {value}
                                    </div>
                                    <p className="mt-2.5 text-[10px] text-zinc-600">
                                      {note}
                                    </p>
                                  </div>
                                ),
                              )}
                            </div>
                            <div className="overview-grid">
                              <Panel
                                title="Your documentation"
                                icon={FileText}
                                action={
                                  <span className="text-[9px] text-violet-300">
                                    {assets?.generatedBy ?? "Source analysis"}
                                  </span>
                                }
                              >
                                <button
                                  onClick={() => navigate("documentation")}
                                  className="group flex w-full items-start gap-4 p-5 text-left"
                                >
                                  <span className="flex h-[76px] w-14 shrink-0 items-center justify-center rounded-lg border border-violet-300/10 bg-violet-400/5 text-violet-300/70">
                                    <FileText size={26} strokeWidth={1.2} />
                                  </span>
                                  <span>
                                    <span className="font-mono text-xs text-zinc-200">
                                      Repository documentation
                                    </span>
                                    <span className="mt-2 block text-[11px] leading-5 text-zinc-500">
                                      {readme
                                        ? "Purpose, architecture, APIs, models, and local tasks."
                                        : "Reanalyze to generate repository documentation."}
                                    </span>
                                    <span className="mt-3 block text-[10px] text-violet-400">
                                      Open documentation →
                                    </span>
                                  </span>
                                </button>
                              </Panel>
                              <Panel title="Tech stack" icon={Boxes}>
                                <div className="flex flex-wrap gap-2 px-5 pb-4 pt-5">
                                  {techStack.map((tech, index) => (
                                    <span key={tech} className="tech-pill">
                                      <span
                                        className={
                                          index % 2
                                            ? "text-cyan-300"
                                            : "text-violet-300"
                                        }
                                      >
                                        ✳
                                      </span>
                                      {tech}
                                    </span>
                                  ))}
                                  {!techStack.length && (
                                    <span className="text-xs text-zinc-500">
                                      No recognized framework manifests in the
                                      inspected files.
                                    </span>
                                  )}
                                </div>
                                <p className="px-5 pb-5 text-[10px] text-zinc-600">
                                  Detected from inspected dependency manifests
                                </p>
                              </Panel>
                            </div>
                            <Panel
                              title="Good places to start"
                              icon={Braces}
                              className="mt-5"
                              action={
                                <Button
                                  variant="ghost"
                                  size="sm"
                                  onClick={() => navigate("tour")}
                                >
                                  Explore files
                                  <ArrowRight />
                                </Button>
                              }
                            >
                              <div className="grid divide-y divide-white/6 md:grid-cols-3 md:divide-x md:divide-y-0">
                                {coreFiles.slice(0, 3).map((file, index) => (
                                  <button
                                    key={file.path}
                                    onClick={() => {
                                      setTourPath(file.path);
                                      navigate("tour");
                                    }}
                                    className="flex min-w-0 items-center gap-3 p-5 text-left hover:bg-white/[0.025]"
                                  >
                                    <span className="font-mono text-[11px] text-zinc-700">
                                      0{index + 1}
                                    </span>
                                    <FileCode2
                                      size={18}
                                      className="shrink-0 text-violet-400/70"
                                    />
                                    <span className="min-w-0">
                                      <span className="block truncate font-mono text-[11px] text-zinc-300">
                                        {file.path.split("/").pop()}
                                      </span>
                                      <span className="mt-1 block text-[10px] text-zinc-600">
                                        {file.label}
                                      </span>
                                    </span>
                                  </button>
                                ))}
                              </div>
                            </Panel>
                            <button
                              onClick={() => setChat(true)}
                              className="assistant-banner mt-5 flex w-full items-center gap-4 rounded-xl border border-violet-400/15 px-5 py-4 text-left"
                            >
                              <span className="flex size-9 items-center justify-center rounded-xl bg-violet-500/10 text-violet-300">
                                <Sparkles size={18} />
                              </span>
                              <span className="flex-1">
                                <span className="text-xs text-zinc-200">
                                  Every codebase has a story. Ask yours.
                                </span>
                                <span className="mt-1 block text-[11px] text-zinc-500">
                                  {chatReady
                                    ? "Ask a question and follow citations back to the source."
                                    : "Configure Gemini or Groq to enable the assistant."}
                                </span>
                              </span>
                              <ArrowRight
                                size={15}
                                className="text-violet-300"
                              />
                            </button>
                          </>
                        )}
                        {section === "architecture" && (
                          <Panel
                            title="System architecture"
                            icon={Network}
                            action={
                              diagram && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  onClick={() =>
                                    downloadText("architecture.mmd", diagram)
                                  }
                                >
                                  <ArrowDownToLine />
                                  Export Mermaid
                                </Button>
                              )
                            }
                          >
                            {assets?.architectureTree?.length ? (
                              <ArchitectureExplorer
                                nodes={assets.architectureTree}
                                flows={assets.flows}
                                repository={name}
                                openFile={openSource}
                              />
                            ) : diagram ? (
                              <ArchitectureMap
                                expanded
                                source={diagram}
                                description={`Architecture for ${name}`}
                              />
                            ) : (
                              <Empty
                                title="Architecture unavailable"
                                text="Reanalyze this repository to build its source-based diagram."
                              />
                            )}
                          </Panel>
                        )}
                        {section === "documentation" && (
                          <Panel
                            title="Repository documentation"
                            icon={FileText}
                            action={
                              <span className="text-[10px] text-zinc-500">
                                {assets?.documentationWords === undefined
                                  ? (assets?.generatedBy ?? "Source analysis")
                                  : `${assets.documentationWords.toLocaleString()} words`}
                              </span>
                            }
                          >
                            {readme ? (
                              <article className="mx-auto max-w-[850px] p-6 sm:p-10">
                                {active?.status === "processing" &&
                                  active.progress >= 52 &&
                                  active.progress < 75 &&
                                  (config.gemini || config.groq) && (
                                    <p
                                      role="status"
                                      className="mb-5 rounded-lg border border-violet-400/20 bg-violet-500/10 px-4 py-3 text-sm text-violet-100"
                                    >
                                      Writing the detailed guide. The
                                      source-based preview is available below.
                                    </p>
                                  )}
                                {active?.status === "ready" &&
                                  assets?.documentationWords !== undefined &&
                                  assets.documentationWords <
                                    minimumGuideWords && (
                                    <p
                                      role="status"
                                      className="mb-5 rounded-lg border border-white/10 px-4 py-3 text-sm text-zinc-300"
                                    >
                                      Guide preview. This analysis produced{" "}
                                      {assets.documentationWords.toLocaleString()}{" "}
                                      of the requested{" "}
                                      {minimumGuideWords.toLocaleString()}{" "}
                                      words. Reanalyze to try generating a
                                      fuller guide.
                                    </p>
                                  )}
                                <Markdown>{readme}</Markdown>
                              </article>
                            ) : (
                              <Empty
                                title="Documentation unavailable"
                                text="Reanalyze this repository to generate documentation from the source."
                              />
                            )}
                          </Panel>
                        )}
                        {section === "tour" && (
                          <CodeTour
                            key={`${selected}:${tourPath}`}
                            initialPath={tourPath}
                            entries={treeEntries}
                            highlights={coreFiles}
                            repositoryId={selected}
                            commitUrl={data?.repository.url}
                            commitSha={data?.commitSha}
                            complete={Boolean(data.repository.entries)}
                          />
                        )}
                      </>
                    )}
                  </motion.div>
                </AnimatePresence>
              </>
            )}
          </main>
        </div>
        <AnimatePresence>
          {selected && data && !chat && (
            <motion.div
              initial={{ opacity: 0, y: 15 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              className="fixed bottom-6 right-6 z-30"
            >
              <Button
                size="lg"
                onClick={() => setChat(true)}
                className="chat-launcher !h-12 !rounded-full !px-5"
              >
                <Sparkles />
                Ask CodeLens
                <Plus className="ml-1 !size-3" />
              </Button>
            </motion.div>
          )}
        </AnimatePresence>
        {selected && (
          <ChatDrawer
            key={selected}
            open={chat}
            onOpenChange={setChat}
            repositoryId={selected}
            repositoryName={name}
            privateHistory={config.database === "private-postgresql"}
            ready={chatReady}
          />
        )}
        <Modal
          open={view === "mobile"}
          onOpenChange={(open) => !open && setView(null)}
          title="Your workspace"
          description="Explore your codebase."
        >
          <div className="flex max-h-[60dvh] flex-col overflow-auto">
            {sidebar}
          </div>
        </Modal>
        <Modal
          open={view === "delete" && Boolean(deleteTarget)}
          onOpenChange={(open) => {
            if (!open && !deleting) {
              setDeleteTarget(null);
              setView(null);
            }
          }}
          title={
            "Delete " + (deleteTarget?.name ?? "repository") + " from history?"
          }
          description="This removes the analysis from your saved history and deletes its associated chat and index data."
        >
          {deleteError && (
            <p role="alert" className="mb-4 text-sm text-rose-300">
              {deleteError}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button
              variant="outline"
              disabled={deleting}
              onClick={() => setView(null)}
            >
              Cancel
            </Button>
            <Button disabled={deleting} onClick={deleteRepository}>
              {deleting ? "Deleting…" : "Delete from history"}
            </Button>
          </div>
        </Modal>

        {cmdPaletteOpen && (
          <CommandPalette
            onClose={() => setCmdPaletteOpen(false)}
            onSelect={openSearchHit}
            commands={[
              { title: "Analyze a repository", run: () => home() },
              ...(active && !busy
                ? [
                    {
                      title: "Reanalyze current repository",
                      run: () => void analyze(active.url),
                    },
                  ]
                : []),
              ...(readme && !pdfDownloading
                ? [
                    {
                      title: "Download documentation PDF",
                      run: () => void downloadPdf(),
                    },
                  ]
                : []),
            ]}
            repositories={history}
            activeRepo={active}
            activeData={active?.data}
          />
        )}
      </div>
    </MotionConfig>
  );
}
