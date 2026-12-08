"use client";

import { useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  ArrowRight,
  ChevronRight,
  FileCode2,
  Network,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
} from "lucide-react";
import type { ArchitectureFlow, ArchitectureNode } from "@/lib/types";
import styles from "./architecture-explorer.module.css";

export function ArchitectureExplorer({
  nodes,
  flows = [],
  repository,
  openFile,
}: {
  nodes: ArchitectureNode[];
  flows?: ArchitectureFlow[];
  repository: string;
  openFile: (path: string) => void;
}) {
  const [expanded, setExpanded] = useState(new Set<string>());
  const [selectedId, setSelectedId] = useState<string>();
  const [minimized, setMinimized] = useState(false);
  const [zoom, setZoom] = useState(100);
  const reduceMotion = useReducedMotion();
  const byId = new Map<string, ArchitectureNode>();
  const pending = [...nodes];
  while (pending.length) {
    const node = pending.pop()!;
    byId.set(node.id, node);
    pending.push(...node.children);
  }
  const selected = selectedId ? byId.get(selectedId) : undefined;
  const related = selected
    ? flows.filter(
        (flow) => flow.from === selected.id || flow.to === selected.id,
      )
    : flows;
  const structure = (branches: ArchitectureNode[]) => (
    <ul className={styles.branches}>
      {branches.map((node) => {
        const expandable = node.children.length > 0;
        const open = expanded.has(node.id);
        const chosen = selected?.id === node.id;
        return (
          <motion.li
            className={styles.branch}
            key={node.id}
            layout={reduceMotion ? false : "position"}
            transition={{
              layout: { duration: 0.28, ease: [0.22, 1, 0.36, 1] },
            }}
          >
            <button
              type="button"
              aria-expanded={expandable ? open : undefined}
              aria-current={chosen ? "true" : undefined}
              onClick={() => {
                setSelectedId(node.id);
                if (expandable)
                  setExpanded((before) => {
                    const next = new Set(before);
                    if (next.has(node.id)) next.delete(node.id);
                    else next.add(node.id);
                    return next;
                  });
              }}
              className={
                "flex min-h-11 w-44 shrink-0 items-center gap-2.5 rounded-lg border px-3 py-2.5 text-left text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-violet-300 sm:w-48 " +
                (chosen
                  ? "border-violet-400/65 bg-[#291f42] text-violet-100"
                  : "border-white/10 bg-[#191722] text-zinc-200 hover:border-violet-400/45")
              }
            >
              {expandable ? (
                <ChevronRight
                  size={15}
                  className={`shrink-0 text-violet-300 motion-safe:transition-transform ${open ? "rotate-90" : ""}`}
                />
              ) : (
                <span className="mx-1 size-1.5 shrink-0 rounded-full bg-cyan-300/75" />
              )}
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {node.title}
              </span>
            </button>
            <AnimatePresence initial={false}>
              {open && (
                <motion.div
                  className={styles.children}
                  initial={{
                    opacity: 0,
                    height: reduceMotion ? "auto" : 0,
                    x: reduceMotion ? 0 : -10,
                  }}
                  animate={{ opacity: 1, x: 0, height: "auto" }}
                  exit={{
                    opacity: 0,
                    height: reduceMotion ? "auto" : 0,
                    x: reduceMotion ? 0 : -10,
                  }}
                  transition={{
                    duration: reduceMotion ? 0 : 0.32,
                    ease: [0.22, 1, 0.36, 1],
                  }}
                >
                  {structure(node.children)}
                </motion.div>
              )}
            </AnimatePresence>
          </motion.li>
        );
      })}
    </ul>
  );

  return (
    <div className={styles.explorer}>
      {!minimized && (
        <p className="border-b border-white/8 px-5 py-3 text-xs leading-5 text-zinc-400">
          Click a node to expand its branches to the right. Scroll to follow
          deeper branches.
        </p>
      )}
      <div className={styles.layout}>
        <div className="min-w-0">
          <div className="flex items-center justify-end gap-3 border-b border-white/8 px-5 py-2">
            {!minimized && (
              <div
                className="flex items-center gap-1 text-xs text-zinc-400"
                aria-label="Architecture zoom"
              >
                <button
                  type="button"
                  aria-label="Zoom out"
                  disabled={zoom <= 50}
                  onClick={() => setZoom((value) => Math.max(50, value - 10))}
                  className="rounded-md p-2 hover:bg-white/5 disabled:opacity-35"
                >
                  <Minus size={16} />
                </button>
                <button
                  type="button"
                  aria-label="Reset zoom"
                  onClick={() => setZoom(100)}
                  className="min-w-12 rounded-md px-1 py-2 tabular-nums hover:bg-white/5"
                >
                  {zoom}%
                </button>
                <button
                  type="button"
                  aria-label="Zoom in"
                  disabled={zoom >= 175}
                  onClick={() => setZoom((value) => Math.min(175, value + 10))}
                  className="rounded-md p-2 hover:bg-white/5 disabled:opacity-35"
                >
                  <Plus size={16} />
                </button>
              </div>
            )}
            <button
              onClick={() => setMinimized(!minimized)}
              aria-label={minimized ? "Maximize diagram" : "Minimize diagram"}
              className="p-1.5 rounded-lg hover:bg-white/5 transition-colors text-zinc-400 hover:text-zinc-200"
              title={minimized ? "Maximize" : "Minimize"}
            >
              {minimized ? <Maximize2 size={16} /> : <Minimize2 size={16} />}
            </button>
          </div>
          <AnimatePresence mode="popLayout">
            {!minimized && (
              <motion.div
                key="expanded"
                initial={{ opacity: 0, height: 0 }}
                animate={{ opacity: 1, height: "auto" }}
                exit={{ opacity: 0, height: 0 }}
                transition={{ duration: 0.2, ease: [0.22, 1, 0.36, 1] }}
              >
                <div className="min-w-0">
                  <nav
                    aria-label="Architecture branches"
                    tabIndex={0}
                    className="diagram-grid max-h-[65vh] overflow-auto p-5 focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-violet-300 sm:p-6"
                  >
                    <div
                      className="flex min-h-56 w-max items-center"
                      style={{ zoom: zoom / 100 }}
                    >
                      <div className="flex w-44 shrink-0 items-center gap-2.5 rounded-lg border border-violet-300/40 bg-[#261c3e] px-3 py-3 text-sm font-medium text-violet-100 sm:w-52">
                        <Network size={16} className="shrink-0" />
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          {repository}
                        </span>
                      </div>
                      <div className={styles.children}>{structure(nodes)}</div>
                    </div>
                  </nav>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
        <aside
          aria-label="Architecture details"
          tabIndex={0}
          className={`${styles.details} space-y-5 p-5 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-violet-300 sm:p-6`}
        >
          {selected ? (
            <>
              <div>
                <h3 className="text-base font-semibold text-zinc-100">
                  {selected.title}
                </h3>
                <p className="mt-2 text-sm leading-6 text-zinc-300">
                  {selected.description}
                </p>
              </div>
              {!!selected.paths.length && (
                <div className="space-y-2">
                  <h4 className="text-xs font-semibold text-zinc-300">
                    Source files
                  </h4>
                  {selected.paths.map((path) => (
                    <button
                      key={path}
                      onClick={() => openFile(path)}
                      className="flex max-w-full items-center gap-2 text-left text-xs text-violet-300 hover:underline"
                    >
                      <FileCode2 size={14} className="shrink-0" />
                      <span className="break-all">{path}</span>
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="space-y-3">
              <h3 className="text-base font-semibold text-zinc-100">
                Main components
              </h3>
              {nodes
                .filter((node) => node.children.length)
                .slice(0, 5)
                .map((node) => (
                  <div key={node.id}>
                    <p className="text-sm font-medium text-zinc-200">
                      {node.title}
                    </p>
                    <p className="mt-1 text-xs leading-5 text-zinc-400">
                      {node.description}
                    </p>
                  </div>
                ))}
            </div>
          )}
          {!!related.length && (
            <div className="space-y-3 border-t border-white/8 pt-4">
              <h4 className="text-xs font-semibold text-zinc-300">
                How components connect
              </h4>
              {related.slice(0, 10).map((flow, index) => (
                <div key={flow.from + flow.to + index}>
                  <p className="flex flex-wrap items-center gap-1.5 text-xs text-cyan-200">
                    {byId.get(flow.from)?.title ?? flow.from}
                    <ArrowRight size={12} />
                    {byId.get(flow.to)?.title ?? flow.to}
                  </p>
                  <p className="mt-1 text-xs leading-5 text-zinc-400">
                    {flow.description}
                  </p>
                </div>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  );
}
