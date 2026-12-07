import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { database, type Database, type Query } from "./database";
import { AppError } from "./errors";
import { deleteNamespace } from "./vectors";
import type {
  ChatMessage,
  RepositoryData,
  RepositoryRecord,
  RepositorySummary,
  WorkspaceSearchHit,
} from "../types";

function record(row: Record<string, unknown>): RepositoryRecord {
  let data: RepositoryRecord["data"] = null;
  if (row.data) {
    try {
      data = JSON.parse(String(row.data));
    } catch {
      // Corrupted data - treat as null instead of crashing
      data = null;
    }
  }
  return {
    id: String(row.id),
    ownerId: String(row.owner_id),
    url: String(row.url),
    name: String(row.name),
    status: row.status as RepositoryRecord["status"],
    stage: String(row.stage),
    progress: Number(row.progress),
    error: row.error ? String(row.error) : null,
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    attempts: Number(row.attempts),
    leaseToken: row.lease_token ? String(row.lease_token) : null,
    leaseUntil: Number(row.lease_until),
    data,
  };
}
export function summary(repo: RepositoryRecord): RepositorySummary {
  const {
    data,
    ownerId: _owner,
    leaseToken: _token,
    leaseUntil: _until,
    ...result
  } = repo;
  return {
    ...result,
    languages: data?.languages ?? {},
    techStack: data?.techStack ?? [],
  };
}

function quotaExceeded() {
  return new AppError(
    "Workspace request limit reached. Please try again later.",
    429,
  );
}

const repositoryFields =
  "id, owner_id, url, name, status, stage, progress, error, created_at, updated_at, attempts, lease_token, lease_until";

export class WorkspaceStore {
  constructor(private db: Database) {}
  get historyOnly() {
    return Boolean(this.db.historyEncryption);
  }
  private repository(row: Record<string, unknown>) {
    const encryption = this.db.historyEncryption;
    if (!encryption) return record(row);
    const result = { ...row };
    for (const field of ["url", "name", "data"]) {
      if (typeof result[field] === "string")
        result[field] = encryption.open(
          String(row.owner_id),
          String(row.id),
          field,
          result[field],
        );
    }
    return record(result);
  }
  private protect(owner: string, id: string, field: string, value: string) {
    return this.db.historyEncryption?.seal(owner, id, field, value) ?? value;
  }
  private urlHash(owner: string, normalizedUrl: string) {
    return (
      this.db.historyEncryption?.repositoryUrlHash(owner, normalizedUrl) ??
      createHash("sha256").update(normalizedUrl).digest("hex")
    );
  }
  async recordAccountActivity(owner: string, query = this.db.query) {
    if (!this.db.scope) return;
    const now = Date.now();
    await query(
      `INSERT INTO accounts (owner_id,created_at,last_seen_at) VALUES ($1,$2,$2)
       ON CONFLICT (owner_id) DO UPDATE SET last_seen_at=excluded.last_seen_at
       WHERE accounts.last_seen_at < excluded.last_seen_at - 60000`,
      [owner, now],
    );
  }
  async list(owner: string, query = this.db.query) {
    const rows = await query(
      `SELECT ${repositoryFields}, report_metadata FROM repositories
       WHERE owner_id=$1 ORDER BY created_at DESC, id DESC`,
      [owner],
    );
    const urls = new Set<string>();
    return rows.flatMap((row) => {
      const repo = this.repository(row);
      const url = repo.url.toLowerCase();
      if (urls.has(url)) return [];
      urls.add(url);
      return [
        { ...summary(repo), ...this.reportMetadata(owner, repo.id, row) },
      ];
    });
  }
  private reportMetadata(
    owner: string,
    id: string,
    row: Record<string, unknown>,
  ) {
    if (typeof row.report_metadata !== "string") return undefined;
    const text =
      this.db.historyEncryption?.open(
        owner,
        id,
        "report_metadata",
        row.report_metadata,
      ) ?? row.report_metadata;
    return JSON.parse(text) as Pick<RepositoryData, "languages" | "techStack">;
  }
  private async find(owner: string, id: string, query: Query) {
    const [row] = await query(
      `SELECT ${repositoryFields}, data FROM repositories WHERE owner_id=$1 AND id=$2`,
      [owner, id],
    );
    return row ? this.repository(row) : null;
  }
  async get(owner: string, id: string) {
    const repo = await this.find(owner, id, this.db.query);
    if (!repo) throw new AppError("Repository not found.", 404);
    return repo;
  }
  async readHistory(owner: string) {
    return this.withQuotas(owner, [["read", 120, 60_000]], async (query) => {
      await this.recordAccountActivity(owner, query);
      return this.list(owner, query);
    });
  }
  async search(owner: string, term: string): Promise<WorkspaceSearchHit[]> {
    await this.quota(owner, "search", 120, 60_000);
    const words = term.toLowerCase().split(/\s+/);
    const matches = (text: string) => {
      const lower = text.toLowerCase();
      return words.every((word) => lower.includes(word));
    };
    const [rows, conversations] = await Promise.all([
      this.db.query(
        `SELECT ${repositoryFields}, data, source_index FROM repositories WHERE owner_id=$1 ORDER BY created_at DESC, id DESC`,
        [owner],
      ),
      this.db.query(
        "SELECT repository_id, messages FROM conversations WHERE owner_id=$1",
        [owner],
      ),
    ]);
    const conversationByRepo = new Map(
      conversations.map((row) => [
        String(row.repository_id),
        String(row.messages),
      ]),
    );
    const results: WorkspaceSearchHit[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const repo = this.repository(row);
      const url = repo.url.toLowerCase();
      if (seen.has(url)) continue;
      seen.add(url);
      const base = { repositoryId: repo.id, repositoryName: repo.name };
      const data = repo.data;
      const metadata = [
        repo.name,
        repo.url,
        repo.status,
        repo.stage,
        data?.repository.description,
        ...(data?.techStack ?? []),
        ...Object.keys(data?.languages ?? {}),
      ].join(" ");
      if (matches(metadata))
        results.push({ ...base, title: repo.name, section: "overview" });
      const messages = conversationByRepo.get(repo.id);
      if (messages) {
        const text =
          this.db.historyEncryption?.open(
            owner,
            repo.id,
            "messages",
            messages,
          ) ?? messages;
        if (
          (JSON.parse(text) as ChatMessage[]).some((message) =>
            matches(message.content),
          )
        )
          results.push({
            ...base,
            title: "Saved conversation",
            section: "overview",
            openChat: true,
          });
      }
      if (!data) {
        if (results.length >= 30) break;
        continue;
      }
      const readme = data.assets?.readme;
      if (readme && matches(readme))
        results.push({
          ...base,
          title: "Documentation",
          section: "documentation",
        });
      const nodes = [...(data.assets?.architectureTree ?? [])];
      while (nodes.length) {
        const node = nodes.pop()!;
        if (
          matches(`${node.title} ${node.description} ${node.paths.join(" ")}`)
        ) {
          results.push({ ...base, title: node.title, section: "architecture" });
          break;
        }
        nodes.push(...node.children);
      }
      const sources = new Map(
        data.files.map((file) => [file.path, file.content]),
      );
      if (this.db.historyEncryption && typeof row.source_index === "string") {
        const text = this.db.historyEncryption.open(
          owner,
          repo.id,
          "source_index",
          row.source_index,
        );
        for (const [path, words] of JSON.parse(text) as [string, string][])
          sources.set(path, words);
      }
      let files = 0;
      for (const path of new Set([
        ...data.repository.paths,
        ...sources.keys(),
      ])) {
        if (!matches(`${path} ${sources.get(path) ?? ""}`)) continue;
        results.push({
          ...base,
          title: path.split("/").at(-1) ?? path,
          section: "tour",
          path,
        });
        if (++files === 5) break;
      }
      if (results.length >= 30) break;
    }
    return results.slice(0, 30);
  }
  async readReport(owner: string, id: string) {
    const repo = await this.withQuotas(
      owner,
      [["read", 120, 60_000]],
      async (query) => {
        const saved = await this.find(owner, id, query);
        if (saved?.status === "processing" && saved.leaseUntil < Date.now()) {
          await this.expire(owner, id, query);
          return this.find(owner, id, query);
        }
        return saved;
      },
    );
    if (!repo) throw new AppError("Repository not found.", 404);
    return repo;
  }
  async create(owner: string, url: string, name: string, requestId?: string) {
    const id = requestId
      ? createHash("sha256")
          .update(owner + "\0" + requestId)
          .digest("hex")
      : randomUUID();
    const normalizedUrl = url.toLowerCase();
    const urlHash = this.urlHash(owner, normalizedUrl);
    const result = await this.db.transaction(async (query) => {
      // SQLite already serializes writers with BEGIN IMMEDIATE.
      if (this.db.dialect === "postgresql")
        await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
          owner,
        ]);
      const [request] = requestId
        ? await query(
            "SELECT repository_id FROM analysis_requests WHERE owner_id=$1 AND request_id=$2",
            [owner, id],
          )
        : [];
      const [saved] = requestId
        ? await query(
            `SELECT ${repositoryFields}, report_metadata FROM repositories WHERE owner_id=$1 AND id=$2`,
            [owner, String(request?.repository_id ?? id)],
          )
        : [];
      const replay = saved && this.repository(saved);
      if (replay && replay.url.toLowerCase() !== normalizedUrl)
        throw new AppError(
          "This analysis request belongs to a different repository.",
          409,
        );
      if (replay) return replay;
      const candidates = await query(
        `SELECT ${repositoryFields} FROM repositories
         WHERE owner_id=$1 AND (url_hash=$2 OR url_hash IS NULL OR status IN ('queued','processing'))
         ORDER BY CASE WHEN status IN ('queued','processing') THEN 0 ELSE 1 END, created_at DESC, id DESC`,
        [owner, urlHash],
      );
      const existing = candidates.map((row) => this.repository(row));
      const matches = existing.filter(
        (repo) => repo.url.toLowerCase() === normalizedUrl,
      );
      const current = matches[0];
      const running =
        current &&
        (current.status === "queued" || current.status === "processing");
      const rememberRequest = async (repositoryId: string) => {
        if (requestId)
          await query(
            "INSERT INTO analysis_requests (owner_id, request_id, repository_id) VALUES ($1,$2,$3)",
            [owner, id, repositoryId],
          );
      };
      const removeDuplicates = async (repositoryId: string) => {
        for (const duplicate of matches.slice(1)) {
          await query(
            "UPDATE analysis_requests SET repository_id=$1 WHERE owner_id=$2 AND repository_id=$3",
            [repositoryId, owner, duplicate.id],
          );
          await this.remove(owner, duplicate.id, query);
        }
      };
      if (running) {
        await rememberRequest(current.id);
        await removeDuplicates(current.id);
        return current;
      }
      if (
        existing.filter(
          (repo) => repo.status === "queued" || repo.status === "processing",
        ).length >= 2
      )
        throw new AppError(
          "Two analyses are already running. Wait for one to finish or cancel it.",
          429,
        );
      if (
        !(await this.consumeQuotas(
          owner,
          [
            ["ingestion-hour", 10, 3_600_000],
            ["ingestion-day", 30, 86_400_000],
          ],
          query,
        ))
      )
        return null;
      await this.recordAccountActivity(owner, query);
      const now = Date.now();
      const repositoryId = current?.id ?? id;
      const [row] = current
        ? await query(
            `UPDATE repositories SET status='queued',stage='Waiting to start',progress=0,error=NULL,attempts=0,lease_token=NULL,lease_until=0,created_at=$1,updated_at=$1,url_hash=$2 WHERE owner_id=$3 AND id=$4 RETURNING ${repositoryFields}`,
            [now, urlHash, owner, repositoryId],
          )
        : await query(
            `INSERT INTO repositories (id,owner_id,url,name,status,stage,progress,created_at,updated_at,url_hash) VALUES ($1,$2,$3,$4,'queued','Waiting to start',0,$5,$5,$6) RETURNING ${repositoryFields}`,
            [
              repositoryId,
              owner,
              this.protect(owner, repositoryId, "url", url),
              this.protect(owner, repositoryId, "name", name),
              now,
              urlHash,
            ],
          );
      await rememberRequest(repositoryId);
      await removeDuplicates(repositoryId);
      return this.repository(row);
    });
    if (!result) throw quotaExceeded();
    return result;
  }
  async claim(owner: string, id: string) {
    const now = Date.now();
    const rows = await this.db.query(
      `UPDATE repositories SET status='processing',stage='Fetching repository',lease_token=$1,lease_until=$2,updated_at=$3,attempts=attempts+1 WHERE id=$4 AND owner_id=$5 AND attempts<3 AND (status='queued' OR (status='processing' AND lease_until<$3)) RETURNING ${repositoryFields}, data`,
      [randomUUID(), now + 270_000, now, id, owner],
    );
    return rows[0] ? this.repository(rows[0]) : null;
  }
  async save(
    repo: RepositoryRecord,
    patch: {
      progress: number;
      stage: string;
      data?: RepositoryData;
      indexSource?: boolean;
      status?: "ready" | "failed";
      error?: string;
    },
  ) {
    const data =
      patch.data && this.historyOnly
        ? {
            ...patch.data,
            files: [],
            chunks: [],
            coreFiles: patch.data.coreFiles.map((file) => ({
              ...file,
              code: "",
            })),
            assets: patch.data.assets && {
              ...patch.data.assets,
              coreFiles: patch.data.assets.coreFiles.map((file) => ({
                ...file,
                code: "",
              })),
            },
          }
        : patch.data;
    // Keep searchable vocabulary for hosted reports without retaining ordered source text.
    const sourceIndex =
      patch.indexSource && patch.data && this.historyOnly
        ? this.protect(
            repo.ownerId,
            repo.id,
            "source_index",
            JSON.stringify(
              patch.data.files.map((file) => [
                file.path,
                [
                  ...new Set(
                    (
                      file.content.toLowerCase().match(/[\p{L}\p{N}_$]+/gu) ??
                      []
                    ).filter((word) => word.length >= 2 && word.length <= 64),
                  ),
                ]
                  .sort()
                  .join(" "),
              ]),
            ),
          )
        : null;
    const now = Date.now();
    const status = patch.status || "processing";
    const error = patch.error || null;
    const rows = await this.db.transaction(async (query) => {
      const updated = await query(
        "UPDATE repositories SET progress=$1,stage=$2,data=COALESCE($3,data),status=$4,error=$5,updated_at=$6,report_metadata=COALESCE($10,report_metadata),source_index=COALESCE($11,source_index) WHERE id=$7 AND owner_id=$8 AND lease_token=$9 AND status='processing' RETURNING id",
        [
          patch.progress,
          patch.stage,
          data
            ? this.protect(repo.ownerId, repo.id, "data", JSON.stringify(data))
            : null,
          status,
          error,
          now,
          repo.id,
          repo.ownerId,
          repo.leaseToken,
          data
            ? this.protect(
                repo.ownerId,
                repo.id,
                "report_metadata",
                JSON.stringify({
                  languages: data.languages,
                  techStack: data.techStack,
                }),
              )
            : null,
          sourceIndex,
        ],
      );
      if (
        updated.length &&
        data &&
        repo.data?.namespace &&
        repo.data.namespace !== data.namespace
      )
        await this.queueCleanup(repo.ownerId, repo.data.namespace, query);
      return updated;
    });
    if (!rows[0]) throw new AppError("Analysis cancelled or superseded.", 409);
    Object.assign(repo, {
      data: data ?? repo.data,
      status,
      error,
      updatedAt: now,
      progress: patch.progress,
      stage: patch.stage,
    });
    return repo;
  }
  async cancel(owner: string, id: string) {
    await this.get(owner, id);
    await this.db.query(
      "UPDATE repositories SET status='cancelled',stage='Cancelled',updated_at=$1 WHERE id=$2 AND owner_id=$3 AND status IN ('queued','processing')",
      [Date.now(), id, owner],
    );
  }
  async checkLease(repo: RepositoryRecord) {
    const [current] = await this.db.query(
      "SELECT status,lease_token FROM repositories WHERE owner_id=$1 AND id=$2",
      [repo.ownerId, repo.id],
    );
    if (
      current?.status !== "processing" ||
      current.lease_token !== repo.leaseToken
    )
      throw new AppError("Analysis cancelled or superseded.", 409);
  }
  async delete(owner: string, id: string) {
    await this.db.transaction(async (query) => {
      if (this.db.dialect === "postgresql")
        await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
          owner,
        ]);
      const [row] = await query(
        `SELECT ${repositoryFields} FROM repositories WHERE owner_id=$1 AND id=$2`,
        [owner, id],
      );
      if (!row) throw new AppError("Repository not found.", 404);
      const url = this.repository(row).url.toLowerCase();
      const candidates = await query(
        `SELECT ${repositoryFields} FROM repositories WHERE owner_id=$1 AND (id=$2 OR url_hash=$3 OR url_hash IS NULL)`,
        [owner, id, this.urlHash(owner, url)],
      );
      for (const candidate of candidates) {
        const repo = this.repository(candidate);
        if (repo.url.toLowerCase() === url)
          await this.remove(owner, repo.id, query);
      }
    });
  }
  private async queueCleanup(owner: string, namespace: string, query: Query) {
    await query(
      "INSERT INTO vector_cleanup (owner_id, namespace) VALUES ($1,$2) ON CONFLICT DO NOTHING",
      [owner, namespace],
    );
  }
  async flushVectorCleanup(owner: string) {
    if (!process.env.PINECONE_API_KEY || !process.env.PINECONE_INDEX) return;
    const rows = await this.db.query(
      "SELECT namespace FROM vector_cleanup WHERE owner_id=$1 LIMIT 10",
      [owner],
    );
    await Promise.allSettled(
      rows.map(async ({ namespace }) => {
        if (typeof namespace !== "string") return;
        await deleteNamespace(namespace, AbortSignal.timeout(5000));
        await this.db.query(
          "DELETE FROM vector_cleanup WHERE owner_id=$1 AND namespace=$2",
          [owner, namespace],
        );
      }),
    );
  }
  private async remove(owner: string, id: string, query: Query) {
    const lock = this.db.dialect === "postgresql" ? " FOR UPDATE" : "";
    const [row] = await query(
      `SELECT ${repositoryFields}, data FROM repositories WHERE owner_id=$1 AND id=$2` +
        lock,
      [owner, id],
    );
    if (!row) throw new AppError("Repository not found.", 404);
    const namespace = this.repository(row).data?.namespace;
    if (namespace) await this.queueCleanup(owner, namespace, query);
    await query(
      "DELETE FROM conversations WHERE owner_id=$1 AND repository_id=$2",
      [owner, id],
    );
    await query("DELETE FROM chat_locks WHERE bucket=$1", [`${owner}:${id}`]);
    await query("DELETE FROM repositories WHERE owner_id=$1 AND id=$2", [
      owner,
      id,
    ]);
  }
  async expire(owner: string, id: string, query = this.db.query) {
    // A worker that already committed the source snapshot can leave it usable
    // even if the host terminated it during provider work.
    await query(
      `UPDATE repositories SET status='ready',stage='Source snapshot ready',
        error=NULL,progress=100,updated_at=$1 WHERE id=$2 AND owner_id=$3 AND data IS NOT NULL
        AND ((status='processing' AND progress>=52 AND lease_until<$1) OR
          (status='failed' AND progress>=75 AND error=$4))`,
      [
        Date.now(),
        id,
        owner,
        "Analysis reached the server's execution timeout.",
      ],
    );
    await query(
      "UPDATE repositories SET status='failed',stage='Interrupted',error='Analysis was interrupted. Retry to start a new analysis.',updated_at=$1 WHERE id=$2 AND owner_id=$3 AND status='processing' AND lease_until<$1 AND attempts>=3",
      [Date.now(), id, owner],
    );
  }
  async quota(owner: string, action: string, limit: number, windowMs: number) {
    await this.withQuotas(owner, [[action, limit, windowMs]], async () => {});
  }
  private async withQuotas<T>(
    owner: string,
    rules: [action: string, limit: number, windowMs: number][],
    work: (query: Query) => Promise<T>,
  ) {
    const result = await this.db.transaction(async (query) => {
      if (!(await this.consumeQuotas(owner, rules, query))) return null;
      return { value: await work(query) };
    });
    if (!result) throw quotaExceeded();
    return result.value;
  }
  private async consumeQuotas(
    owner: string,
    rules: [action: string, limit: number, windowMs: number][],
    query: Query,
  ) {
    const now = Date.now();
    const buckets = rules.map(([action, limit, windowMs]) => ({
      key: `${owner}:${action}:${Math.floor(now / windowMs)}`,
      expires: now + windowMs,
      limit,
    }));
    const values = buckets
      .map((_, i) => `($${2 * i + 1},1,$${2 * i + 2})`)
      .join(",");
    const counts = await query(
      `INSERT INTO quotas(bucket,count,expires_at) VALUES ${values}
       ON CONFLICT(bucket) DO UPDATE SET count=quotas.count+1 RETURNING bucket,count`,
      buckets.flatMap(({ key, expires }) => [key, expires]),
    );
    await query("DELETE FROM quotas WHERE expires_at<$1", [now]);
    return buckets.every(
      ({ key, limit }) =>
        Number(counts.find((row) => row.bucket === key)?.count) <= limit,
    );
  }
  async messages(owner: string, id: string): Promise<ChatMessage[]> {
    const rows = await this.db.query(
      "SELECT c.messages FROM repositories r LEFT JOIN conversations c ON c.owner_id=r.owner_id AND c.repository_id=r.id WHERE r.owner_id=$1 AND r.id=$2",
      [owner, id],
    );
    if (!rows[0]) throw new AppError("Repository not found.", 404);
    const saved = rows[0].messages;
    if (typeof saved !== "string") return [];
    const text =
      this.db.historyEncryption?.open(owner, id, "messages", saved) ?? saved;
    return JSON.parse(text);
  }
  async saveMessages(owner: string, id: string, messages: ChatMessage[]) {
    await this.db.transaction(async (query) => {
      const lock = this.db.dialect === "postgresql" ? " FOR UPDATE" : "";
      const [repo] = await query(
        "SELECT id FROM repositories WHERE owner_id=$1 AND id=$2" + lock,
        [owner, id],
      );
      if (!repo) throw new AppError("Repository not found.", 404);
      if (messages.length === 0)
        await query(
          "DELETE FROM conversations WHERE owner_id=$1 AND repository_id=$2",
          [owner, id],
        );
      else
        await query(
          "INSERT INTO conversations(repository_id,owner_id,messages,updated_at) VALUES($1,$2,$3,$4) ON CONFLICT(repository_id,owner_id) DO UPDATE SET messages=excluded.messages,updated_at=excluded.updated_at",
          [
            id,
            owner,
            this.protect(
              owner,
              id,
              "messages",
              JSON.stringify(messages.slice(-40)),
            ),
            Date.now(),
          ],
        );
    });
  }
  async lockChat(
    owner: string,
    id: string,
    message = "An answer is already being generated for this repository.",
  ) {
    const token = randomUUID(),
      bucket = `${owner}:${id}`,
      now = Date.now();
    const rows = await this.db.query(
      "INSERT INTO chat_locks(bucket,token,expires_at) VALUES($1,$2,$3) ON CONFLICT(bucket) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at WHERE chat_locks.expires_at<$4 RETURNING token",
      [bucket, token, now + 100_000, now],
    );
    if (!rows[0]) throw new AppError(message, 409);
    return async () => {
      await this.db.query(
        "DELETE FROM chat_locks WHERE bucket=$1 AND token=$2",
        [bucket, token],
      );
    };
  }
}
export async function workspaceStore(owner?: string) {
  const db = await database();
  if (db.scope && !owner) throw new Error("A workspace owner is required.");
  return new WorkspaceStore(db.scope ? db.scope(owner!) : db);
}
