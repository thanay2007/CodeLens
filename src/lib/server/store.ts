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
    // Fetch all repositories and deduplicate by url_hash (only for non-NULL url_hash),
    // keeping only the latest per URL. Records without url_hash are kept as-is.
    const rows = await query(
      `WITH ranked AS (
         SELECT
           id, owner_id, url, name, status, stage, progress, error, created_at, updated_at,
           attempts, lease_token, lease_until, data, url_hash,
           CASE
             WHEN url_hash IS NOT NULL
             THEN ROW_NUMBER() OVER (PARTITION BY owner_id, url_hash ORDER BY created_at DESC, id DESC)
             ELSE 1
           END as rn
         FROM repositories
         WHERE owner_id = $1
       )
       SELECT id, owner_id, url, name, status, stage, progress, error, created_at, updated_at,
              attempts, lease_token, lease_until, data, url_hash
       FROM ranked
       WHERE rn = 1
       ORDER BY created_at DESC, id DESC`,
      [owner],
    );
    return rows.map((row) => summary(this.repository(row)));
  }
  private async find(owner: string, id: string, query: Query) {
    const [row] = await query(
      "SELECT * FROM repositories WHERE owner_id=$1 AND id=$2",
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
  async readReport(owner: string, id: string) {
    const repo = await this.withQuotas(
      owner,
      [["read", 120, 60_000]],
      async (query) => {
        await this.expire(owner, id, query);
        return this.find(owner, id, query);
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
    const urlHash =
      this.db.historyEncryption?.repositoryUrlHash(owner, normalizedUrl) ??
      createHash("sha256").update(normalizedUrl).digest("hex");
    const result = await this.db.transaction(async (query) => {
      // SQLite already serializes writers with BEGIN IMMEDIATE.
      if (this.db.dialect === "postgresql")
        await query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
          owner,
        ]);
      const candidates = await query(
        "SELECT id,owner_id,url,name,status,stage,progress,error,created_at,updated_at,attempts,lease_token,lease_until FROM repositories WHERE owner_id=$1 AND (id=$2 OR status IN ('queued','processing'))",
        [owner, id],
      );
      const existing = candidates.map((row) => this.repository(row));
      const replay = existing.find((repo) => repo.id === id);
      if (replay && replay.url.toLowerCase() !== normalizedUrl)
        throw new AppError(
          "This analysis request belongs to a different repository.",
          409,
        );
      if (replay) return replay;
      if (existing.length >= 2)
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
      const rows = await query(
        "INSERT INTO repositories (id,owner_id,url,name,status,stage,progress,created_at,updated_at,url_hash) VALUES ($1,$2,$3,$4,'queued','Waiting to start',0,$5,$5,$6) RETURNING *",
        [
          id,
          owner,
          this.protect(owner, id, "url", url),
          this.protect(owner, id, "name", name),
          now,
          urlHash,
        ],
      );
      // Only a new, accepted analysis replaces finished reports for this URL.
      const previous = await query(
        "SELECT * FROM repositories WHERE owner_id=$1 AND url_hash=$2 AND status NOT IN ('queued', 'processing')",
        [owner, urlHash],
      );
      for (const row of previous) {
        const repo = this.repository(row);
        if (repo.data?.namespace) await deleteNamespace(repo.data.namespace);
        await query(
          "DELETE FROM conversations WHERE owner_id=$1 AND repository_id=$2",
          [owner, repo.id],
        );
        await query("DELETE FROM chat_locks WHERE bucket=$1", [
          `${owner}:${repo.id}`,
        ]);
        await query("DELETE FROM repositories WHERE owner_id=$1 AND id=$2", [
          owner,
          repo.id,
        ]);
      }
      return this.repository(rows[0]);
    });
    if (!result) throw quotaExceeded();
    return result;
  }
  async claim(owner: string, id: string) {
    const now = Date.now();
    const rows = await this.db.query(
      "UPDATE repositories SET status='processing',stage='Fetching repository',lease_token=$1,lease_until=$2,updated_at=$3,attempts=attempts+1 WHERE id=$4 AND owner_id=$5 AND attempts<3 AND (status='queued' OR (status='processing' AND lease_until<$3)) RETURNING *",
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
    const now = Date.now();
    const status = patch.status || "processing";
    const error = patch.error || null;
    const rows = await this.db.query(
      "UPDATE repositories SET progress=$1,stage=$2,data=COALESCE($3,data),status=$4,error=$5,updated_at=$6 WHERE id=$7 AND owner_id=$8 AND lease_token=$9 AND status='processing' RETURNING id",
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
      ],
    );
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
      const lock = this.db.dialect === "postgresql" ? " FOR UPDATE" : "";
      const [row] = await query(
        "SELECT * FROM repositories WHERE owner_id=$1 AND id=$2" + lock,
        [owner, id],
      );
      if (!row) throw new AppError("Repository not found.", 404);
      const namespace = this.repository(row).data?.namespace;
      if (namespace) await deleteNamespace(namespace);
      await query(
        "DELETE FROM conversations WHERE owner_id=$1 AND repository_id=$2",
        [owner, id],
      );
      await query("DELETE FROM chat_locks WHERE bucket=$1", [`${owner}:${id}`]);
      await query("DELETE FROM repositories WHERE owner_id=$1 AND id=$2", [
        owner,
        id,
      ]);
    });
  }
  async expire(owner: string, id: string, query = this.db.query) {
    // A worker that already committed the source snapshot can leave it usable
    // even if the host terminated it during provider work.
    await query(
      `UPDATE repositories SET status='ready',stage='Source snapshot ready',
        error=NULL,progress=100,updated_at=$1 WHERE id=$2 AND owner_id=$3 AND data IS NOT NULL
        AND ((status='processing' AND lease_until<$1) OR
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
