"use client";

import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion } from "framer-motion";
import {
  Search,
  GitBranch,
  FileCode2,
  LayoutDashboard,
  Network,
  FileText,
  Braces,
  RefreshCw,
  ArrowDownToLine,
  Trash2,
  Plus,
  ChevronDown,
  X,
} from "lucide-react";
import { cn } from "@/lib/utils";
import type {
  RepositoryData,
  RepositorySummary,
  Section,
  SourceFile,
} from "@/lib/types";
import Fuse from "fuse.js";

interface SearchResult {
  type: "repository" | "file" | "view" | "action";
  title: string;
  subtitle?: string;
  description?: string;
  icon: React.ReactNode;
  badge?: string;
  badgeColor?: "violet" | "emerald" | "amber" | "rose" | "cyan";
  techStack?: string[];
  onSelect: () => void;
  keywords: string[];
}

interface CommandPaletteProps {
  isOpen: boolean;
  onClose: () => void;
  onNavigate: (section: Section) => void;
  onSelectRepo: (id: string) => void;
  onOpenFile: (path: string) => void;
  onReanalyze: () => void;
  onExportDocs: (readme: string) => void;
  onDelete: (id: string) => void;
  onNewAnalysis: () => void;
  repositories: RepositorySummary[];
  activeRepo?: RepositorySummary | null;
  activeRepoData?: RepositoryData | null;
  selectedSection: Section;
}

const SECTIONS: {
  id: Section;
  title: string;
  icon: React.ReactNode;
  keywords: string[];
}[] = [
  {
    id: "overview",
    title: "Overview",
    icon: <LayoutDashboard size={16} />,
    keywords: ["overview", "summary", "stats", "health"],
  },
  {
    id: "architecture",
    title: "Architecture",
    icon: <Network size={16} />,
    keywords: ["architecture", "diagram", "system", "structure", "components"],
  },
  {
    id: "documentation",
    title: "Documentation",
    icon: <FileText size={16} />,
    keywords: ["documentation", "docs", "readme", "guide", "reference"],
  },
  {
    id: "tour",
    title: "Code Tour",
    icon: <Braces size={16} />,
    keywords: ["tour", "code", "files", "explore", "browse"],
  },
];

function getStatusColor(
  status: RepositorySummary["status"],
): "violet" | "emerald" | "amber" | "rose" | "cyan" {
  switch (status) {
    case "ready":
      return "emerald";
    case "processing":
    case "queued":
      return "violet";
    case "failed":
      return "rose";
    case "cancelled":
      return "amber";
    default:
      return "cyan";
  }
}

export function CommandPalette({
  isOpen,
  onClose,
  onNavigate,
  onSelectRepo,
  onOpenFile,
  onReanalyze,
  onExportDocs,
  onDelete,
  onNewAnalysis,
  repositories,
  activeRepo,
  activeRepoData,
  selectedSection,
}: CommandPaletteProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [results, setResults] = useState<SearchResult[]>([]);
  const [showAll, setShowAll] = useState(false);
  const fuseRef = useRef<Fuse<RepositorySummary> | null>(null);
  const fileFuseRef = useRef<Fuse<{
    path: string;
    source: SourceFile | undefined;
  }> | null>(null);

  useEffect(() => {
    fuseRef.current = new Fuse(repositories, {
      keys: ["name", "url", "techStack", "languages"],
      threshold: 0.4,
      includeScore: true,
      minMatchCharLength: 2,
    });
  }, [repositories]);

  useEffect(() => {
    if (!activeRepoData) {
      fileFuseRef.current = null;
      return;
    }
    const { repository, files } = activeRepoData;
    const sources = new Map(files.map((file) => [file.path, file]));
    const paths =
      repository.entries
        ?.filter((entry) => entry.kind === "file")
        .map((entry) => entry.path) ?? repository.paths;
    fileFuseRef.current = new Fuse(
      paths.map((path) => ({ path, source: sources.get(path) })),
      { keys: ["path"], threshold: 0.3, minMatchCharLength: 2 },
    );
  }, [activeRepoData]);

  useEffect(() => {
    const newResults: SearchResult[] = [];
    const q = query.trim().toLowerCase();

    if (q.length < 2) {
      newResults.push(
        {
          type: "action",
          title: "Analyze new repository",
          subtitle: "Paste a GitHub URL to start analysis",
          icon: <Plus size={16} className="text-violet-400" />,
          badge: "NEW",
          badgeColor: "violet",
          keywords: ["new", "analyze", "add", "repository", "github"],
          onSelect: () => {
            onNewAnalysis();
            onClose();
          },
        },
        {
          type: "action",
          title: "Reanalyze current repository",
          subtitle: activeRepo
            ? `Refresh ${activeRepo.name}`
            : "No repository selected",
          icon: <RefreshCw size={16} className="text-cyan-400" />,
          badge: activeRepo ? "ACTION" : "DISABLED",
          badgeColor: activeRepo ? "cyan" : "amber",
          keywords: ["reanalyze", "refresh", "update", "retry"],
          onSelect: () => {
            if (activeRepo) {
              onReanalyze();
              onClose();
            }
          },
        },
        {
          type: "action",
          title: "Export documentation",
          subtitle: activeRepo
            ? "Download as Markdown"
            : "No documentation available",
          icon: <ArrowDownToLine size={16} className="text-emerald-400" />,
          badge: activeRepoData?.assets?.readme ? "ACTION" : "DISABLED",
          badgeColor: activeRepoData?.assets?.readme ? "emerald" : "amber",
          keywords: ["export", "download", "documentation", "markdown", "docs"],
          onSelect: () => {
            if (activeRepoData?.assets?.readme) {
              onExportDocs(activeRepoData.assets.readme);
              onClose();
            }
          },
        },
        {
          type: "action",
          title: "Delete from history",
          subtitle: activeRepo
            ? `Remove ${activeRepo.name}`
            : "No repository selected",
          icon: <Trash2 size={16} className="text-rose-400" />,
          badge: activeRepo ? "DANGER" : "DISABLED",
          badgeColor: "rose",
          keywords: ["delete", "remove", "history", "cleanup"],
          onSelect: () => {
            if (activeRepo) {
              onDelete(activeRepo.id);
              onClose();
            }
          },
        },
      );
    }
    if (fuseRef.current && q.length >= 1) {
      const repoResults = fuseRef.current.search(q).slice(0, showAll ? 10 : 5);
      repoResults.forEach((result) => {
        const repo = result.item;
        newResults.push({
          type: "repository",
          title: repo.name,
          subtitle: `${repo.status} \u00B7 ${Object.keys(repo.languages || {}).join(", ") || "No languages"}`,
          description: repo.url,
          icon: <GitBranch size={16} className="text-zinc-400" />,
          badge: repo.status.toUpperCase(),
          badgeColor: getStatusColor(repo.status),
          techStack: repo.techStack,
          keywords: [
            repo.name,
            repo.url,
            ...(repo.techStack || []),
            ...Object.keys(repo.languages || {}),
          ],
          onSelect: () => {
            onSelectRepo(repo.id);
            onClose();
          },
        });
      });
    }

    if (q.length >= 1) {
      SECTIONS.forEach((section) => {
        if (
          section.keywords.some((k) => k.includes(q)) ||
          section.title.toLowerCase().includes(q)
        ) {
          newResults.push({
            type: "view",
            title: section.title,
            subtitle:
              selectedSection === section.id
                ? "Current view"
                : "Switch to this view",
            icon: section.icon,
            badge: selectedSection === section.id ? "ACTIVE" : "VIEW",
            badgeColor: selectedSection === section.id ? "violet" : "cyan",
            keywords: section.keywords,
            onSelect: () => {
              onNavigate(section.id);
              onClose();
            },
          });
        }
      });
    }

    if (fileFuseRef.current && q.length >= 2) {
      const fileResults = fileFuseRef.current
        .search(q)
        .slice(0, showAll ? 8 : 4);
      fileResults.forEach((result) => {
        const file = result.item;
        newResults.push({
          type: "file",
          title: file.path.split("/").pop() || file.path,
          subtitle: file.path,
          description: file.source
            ? `${file.source.language} \u00B7 ${file.source.lines} lines`
            : undefined,
          icon: <FileCode2 size={16} className="text-violet-400" />,
          badge: file.source?.language.toUpperCase(),
          badgeColor: "violet",
          keywords: [file.path],
          onSelect: () => {
            onOpenFile(file.path);
            onClose();
          },
        });
      });
    }

    if (q.length === 0 && repositories.length > 0) {
      const recent = repositories.slice(0, 5);
      recent.forEach((repo) => {
        newResults.push({
          type: "repository",
          title: repo.name,
          subtitle: `${repo.status} \u00B7 ${new Date(repo.updatedAt).toLocaleDateString()}`,
          description: repo.url,
          icon: <GitBranch size={16} className="text-zinc-400" />,
          badge: "RECENT",
          badgeColor: "cyan",
          techStack: repo.techStack,
          keywords: [
            repo.name,
            repo.url,
            ...(repo.techStack || []),
            ...Object.keys(repo.languages || {}),
          ],
          onSelect: () => {
            onSelectRepo(repo.id);
            onClose();
          },
        });
      });
    }

    setResults(newResults);
    setSelectedIndex(0);
  }, [
    query,
    showAll,
    repositories,
    activeRepo,
    activeRepoData,
    selectedSection,
    onNavigate,
    onSelectRepo,
    onOpenFile,
    onReanalyze,
    onExportDocs,
    onDelete,
    onNewAnalysis,
    onClose,
  ]);

  useEffect(() => {
    if (isOpen) {
      setTimeout(() => inputRef.current?.focus(), 50);
      setQuery("");
      setShowAll(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        onClose();
        return;
      }
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIndex((i) => Math.min(i + 1, results.length - 1));
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.key === "Enter") {
        e.preventDefault();
        results[selectedIndex]?.onSelect();
        return;
      }
      if (e.key === "Tab") {
        e.preventDefault();
        setShowAll((prev) => !prev);
        return;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, results, selectedIndex, onClose]);

  if (!isOpen) return null;

  const badgeStyles: Record<string, string> = {
    violet: "bg-violet-500/15 text-violet-300 border-violet-500/30",
    emerald: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
    amber: "bg-amber-500/15 text-amber-300 border-amber-500/30",
    rose: "bg-rose-500/15 text-rose-300 border-rose-500/30",
    cyan: "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
  };

  return (
    <AnimatePresence>
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        className="fixed inset-0 z-50"
        onClick={onClose}
      >
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="absolute inset-0 bg-black/40 backdrop-blur-sm"
          style={{ backdropFilter: "blur(8px)" }}
        />
        <motion.div
          initial={{ opacity: 0, y: -20, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -10, scale: 0.98 }}
          transition={{ type: "spring", stiffness: 200, damping: 22 }}
          className="absolute top-16 left-1/2 -translate-x-1/2 w-full max-w-3xl"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="rounded-xl border border-white/10 bg-[#0c0c0f] shadow-[0_25px_50px_-12px_rgba(0,0,0,0.8)] overflow-hidden">
            <div className="relative px-4 py-3 border-b border-white/10 bg-[#0f0f13]">
              <div className="relative">
                <Search
                  size={18}
                  className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500"
                />
                <input
                  ref={inputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="Search repositories, files, views, actions..."
                  className="w-full h-10 pl-10 pr-12 bg-transparent text-sm text-zinc-100 placeholder:text-zinc-500 outline-none font-mono"
                  aria-label="Command palette search"
                  autoComplete="off"
                  spellCheck={false}
                />
                {query && (
                  <motion.button
                    whileHover={{ scale: 1.1 }}
                    whileTap={{ scale: 0.9 }}
                    onClick={() => setQuery("")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 p-1 text-zinc-500 hover:text-zinc-200"
                    aria-label="Clear search"
                  >
                    <X size={16} />
                  </motion.button>
                )}
              </div>
              <div className="mt-2 flex items-center gap-2 text-[10px] text-zinc-500">
                <kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 font-mono">
                  Ctrl/⌘ K
                </kbd>
                <span>to open</span>
                <span className="mx-1">·</span>
                <kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 font-mono">
                  ↑↓
                </kbd>
                <span>to navigate</span>
                <span className="mx-1">·</span>
                <kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 font-mono">
                  Enter
                </kbd>
                <span>to select</span>
                <span className="mx-1">·</span>
                <kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 font-mono">
                  Tab
                </kbd>
                <span>show all</span>
                {results.length > 5 && (
                  <>
                    <span className="mx-1">·</span>
                    <span className="text-violet-400">
                      {results.length} results
                    </span>
                  </>
                )}
              </div>
            </div>
            <AnimatePresence mode="popLayout">
              <motion.div
                key={results.length}
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.2 }}
                className="max-h-[55vh] overflow-auto"
              >
                {results.length === 0 ? (
                  <div className="px-4 py-8 text-center">
                    <Search size={32} className="mx-auto mb-3 text-zinc-600" />
                    <p className="text-zinc-400">No results found</p>
                    <p className="mt-1 text-xs text-zinc-500">
                      Try a different search term
                    </p>
                  </div>
                ) : (
                  <>
                    {results.map((result, index) => {
                      const isSelected = index === selectedIndex;
                      const Icon = result.icon;
                      return (
                        <motion.button
                          key={`${result.type}-${result.title}-${index}`}
                          layout
                          onClick={result.onSelect}
                          className={cn(
                            "w-full px-4 py-3 text-left transition-colors",
                            isSelected
                              ? "bg-violet-500/10 border-l-2 border-violet-400"
                              : "hover:bg-white/3",
                            index > 0 && "border-t border-white/5",
                          )}
                          whileHover={{ x: 4 }}
                        >
                          <div className="flex items-start gap-3">
                            <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white/3">
                              {Icon}
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2">
                                <span className="font-medium text-zinc-100 truncate">
                                  {result.title}
                                </span>
                                {result.badge && (
                                  <span
                                    className={cn(
                                      "shrink-0 rounded px-1.5 py-0.5 text-[9px] font-mono font-medium border",
                                      badgeStyles[
                                        result.badgeColor || "violet"
                                      ],
                                    )}
                                  >
                                    {result.badge}
                                  </span>
                                )}
                              </div>
                              {result.subtitle && (
                                <p className="mt-1 text-xs text-zinc-400 truncate">
                                  {result.subtitle}
                                </p>
                              )}
                              {result.description && (
                                <p className="mt-1 text-[10px] text-zinc-500 font-mono truncate">
                                  {result.description}
                                </p>
                              )}
                              {result.techStack &&
                                result.techStack.length > 0 && (
                                  <div className="mt-2 flex flex-wrap gap-1">
                                    {result.techStack
                                      .slice(0, 4)
                                      .map((tech, i) => (
                                        <span
                                          key={i}
                                          className="px-1.5 py-0.5 text-[9px] rounded bg-white/5 text-zinc-400 border border-white/10"
                                        >
                                          {tech}
                                        </span>
                                      ))}
                                    {result.techStack.length > 4 && (
                                      <span className="px-1.5 py-0.5 text-[9px] rounded bg-white/5 text-zinc-500 border border-white/10">
                                        +{result.techStack.length - 4}
                                      </span>
                                    )}
                                  </div>
                                )}
                            </div>
                            {isSelected && (
                              <motion.div
                                initial={{ opacity: 0, x: -4 }}
                                animate={{ opacity: 1, x: 0 }}
                                className="flex size-5 items-center justify-center text-violet-400"
                              >
                                <ChevronDown size={14} />
                              </motion.div>
                            )}
                          </div>
                        </motion.button>
                      );
                    })}
                    {!showAll && results.length > 5 && (
                      <motion.button
                        onClick={() => setShowAll(true)}
                        className="w-full px-4 py-2.5 text-center text-xs text-violet-400 hover:bg-violet-500/10 border-t border-white/5"
                        whileHover={{
                          backgroundColor: "rgba(139, 92, 246, 0.15)",
                        }}
                      >
                        Show all {results.length} results{" "}
                        <ChevronDown size={12} className="inline ml-1" />
                      </motion.button>
                    )}
                  </>
                )}
              </motion.div>
            </AnimatePresence>

            <div className="px-4 py-2 border-t border-white/5 bg-[#0f0f13]">
              <div className="flex items-center justify-between text-[10px] text-zinc-500">
                <span>{repositories.length} repositories indexed</span>
                <span>
                  Press{" "}
                  <kbd className="px-1.5 py-0.5 bg-white/5 rounded border border-white/10 font-mono">
                    Esc
                  </kbd>{" "}
                  to close
                </span>
              </div>
            </div>
          </div>
        </motion.div>
      </motion.div>
    </AnimatePresence>
  );
}
