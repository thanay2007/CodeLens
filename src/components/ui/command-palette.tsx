"use client";

import Fuse from "fuse.js";
import { useEffect, useMemo, useState } from "react";
import { Search } from "lucide-react";
import { Modal } from "./modal";
import { cn } from "@/lib/utils";
import type {
  RepositoryData,
  RepositorySummary,
  WorkspaceSearchHit,
} from "@/lib/types";

type Command = { title: string; run: () => void };

export function CommandPalette({
  repositories,
  activeRepo,
  activeData,
  commands,
  onSelect,
  onClose,
}: {
  repositories: RepositorySummary[];
  activeRepo: RepositorySummary | null;
  activeData?: RepositoryData | null;
  commands: Command[];
  onSelect: (hit: WorkspaceSearchHit) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(0);
  const [remote, setRemote] = useState<{
    hits: WorkspaceSearchHit[];
    term: string;
    error?: boolean;
  }>();
  const term = query.trim();
  const repositoryIndex = useMemo(
    () =>
      new Fuse(repositories, {
        keys: ["name", "url", "status", "techStack"],
        threshold: 0.35,
      }),
    [repositories],
  );
  const fileIndex = useMemo(
    () =>
      new Fuse(
        activeData?.repository.entries
          ?.filter((entry) => entry.kind === "file")
          .map(({ path }) => path) ??
          activeData?.repository.paths ??
          [],
        { threshold: 0.3 },
      ),
    [activeData],
  );

  useEffect(() => {
    if (term.length < 2) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(
          `/api/repositories/search?${new URLSearchParams({ q: term })}`,
          { signal: controller.signal, cache: "no-store" },
        );
        if (!response.ok) throw new Error("Search failed");
        const { hits } = (await response.json()) as {
          hits: WorkspaceSearchHit[];
        };
        if (!Array.isArray(hits)) throw new Error("Search results unavailable");
        if (!controller.signal.aborted) setRemote({ term, hits });
      } catch {
        if (!controller.signal.aborted)
          setRemote({ term, hits: [], error: true });
      }
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [term]);

  const matches = term
    ? repositoryIndex.search(term, { limit: 8 }).map(({ item }) => item)
    : repositories.slice(0, 3);
  const local: WorkspaceSearchHit[] = matches.map((repo) => ({
    repositoryId: repo.id,
    repositoryName: repo.name,
    title: repo.name,
    section: "overview",
  }));
  if (activeRepo && term.length >= 2) {
    for (const { item: path } of fileIndex.search(term, { limit: 8 }))
      local.push({
        repositoryId: activeRepo.id,
        repositoryName: activeRepo.name,
        title: path.split("/").at(-1) ?? path,
        section: "tour",
        path,
      });
  }
  const hits = new Map<string, WorkspaceSearchHit>();
  for (const hit of [...local, ...(remote?.term === term ? remote.hits : [])])
    hits.set(
      JSON.stringify([hit.repositoryId, hit.section, hit.path ?? hit.title]),
      hit,
    );
  const options = [
    ...[...hits.values()].map((hit) => ({
      title: hit.title,
      detail:
        hit.path ??
        (hit.section === "overview" && !hit.openChat
          ? undefined
          : hit.repositoryName),
      key: JSON.stringify([
        hit.repositoryId,
        hit.section,
        hit.path ?? hit.title,
      ]),
      run: () => onSelect(hit),
    })),
    ...commands
      .filter(
        (command) =>
          !term || command.title.toLowerCase().includes(term.toLowerCase()),
      )
      .map((command) => ({
        ...command,
        detail: undefined,
        key: command.title,
      })),
  ];
  const active = Math.min(selected, options.length - 1);
  const searching = term.length >= 2 && remote?.term !== term;
  const failed = remote?.term === term && remote.error;

  function open(option: (typeof options)[number]) {
    option.run();
    onClose();
  }

  return (
    <Modal
      open
      onOpenChange={(value) => !value && onClose()}
      title="Search"
      description="Find repositories, source files, documentation, architecture, and saved conversations."
    >
      <div className="relative">
        <Search
          aria-hidden="true"
          size={17}
          className="pointer-events-none absolute left-3 top-3.5 text-zinc-500"
        />
        <input
          autoFocus
          aria-label="Search workspace"
          placeholder="Search your workspace…"
          value={query}
          maxLength={160}
          onChange={(event) => {
            setQuery(event.target.value);
            setSelected(0);
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setSelected(
                Math.min(
                  options.length - 1,
                  Math.max(0, active + (event.key === "ArrowDown" ? 1 : -1)),
                ),
              );
            } else if (event.key === "Enter" && options[active]) {
              event.preventDefault();
              open(options[active]);
            }
          }}
          className="h-11 w-full rounded-lg border border-white/10 bg-black/20 pl-10 pr-3 text-sm text-zinc-100 outline-none focus:border-violet-400/60"
        />
      </div>
      {!!options.length && (
        <ul
          aria-label="Search results"
          className="mt-3 max-h-[46dvh] space-y-1 overflow-y-auto pr-1"
        >
          {options.map((option, index) => (
            <li key={option.key}>
              <button
                type="button"
                onClick={() => open(option)}
                className={cn(
                  "w-full rounded-lg border border-transparent px-3 py-2 text-left text-sm text-zinc-100 hover:bg-white/5",
                  active === index && "border-violet-400/20 bg-violet-500/10",
                )}
              >
                <span className="block break-all">{option.title}</span>
                {option.detail && (
                  <span className="mt-0.5 block break-all text-xs text-zinc-400">
                    {option.detail}
                  </span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {(searching || failed || !options.length) && (
        <p role="status" className="mt-3 text-xs text-zinc-400">
          {searching
            ? "Searching saved reports…"
            : failed
              ? "Saved report search is unavailable. Try again."
              : "No results found."}
        </p>
      )}
    </Modal>
  );
}
