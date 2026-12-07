import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  openDatabase,
  initializeDatabase,
} from "../src/lib/server/database.ts";
import { WorkspaceStore } from "../src/lib/server/store.ts";
import { HistoryEncryption } from "../src/lib/server/history-encryption.ts";

test("replaying an analysis submission preserves its ID, quota and finished report", async () => {
  const db = await initializeDatabase(await openDatabase(":memory:"));
  const store = new WorkspaceStore(db);
  const url = "https://github.com/a/b";
  const key = crypto.randomUUID();
  try {
    const [first, retry] = await Promise.all([
      store.create("alice", url, "a/b", key),
      store.create("alice", url, "a/b", key),
    ]);
    assert.equal(retry.id, first.id);
    const lease = await store.claim("alice", first.id);
    assert.ok(lease);
    await store.save(lease, { progress: 100, stage: "Ready", status: "ready" });
    assert.equal(
      (await store.create("alice", url, "a/b", key)).status,
      "ready",
    );
    assert.equal((await store.list("alice")).length, 1);
    assert.deepEqual(
      (await db.query("SELECT count FROM quotas")).map((row) => row.count),
      [1, 1],
    );
    await assert.rejects(
      store.create("alice", url + "2", "a/b2", key),
      /different repository/,
    );
    assert.notEqual((await store.create("bob", url, "a/b", key)).id, first.id);
    await store.create("alice", url, "a/b");
    await store.create("alice", url, "a/b");
    await assert.rejects(store.create("alice", url, "a/b"), /Two analyses/);
  } finally {
    await db.close();
  }
});

test("persisted repository history survives reopening and remains user-scoped", async () => {
  const directory = await mkdtemp(join(tmpdir(), "codelens-store-"));
  const path = join(directory, "test.sqlite");
  const first = await initializeDatabase(await openDatabase(path));
  const id = (
    await new WorkspaceStore(first).create(
      "alice",
      "https://github.com/a/b",
      "a/b",
    )
  ).id;
  await first.close();
  const second = await initializeDatabase(await openDatabase(path));
  try {
    const store = new WorkspaceStore(second);
    assert.equal((await store.get("alice", id)).name, "a/b");
    assert.deepEqual(await store.list("bob"), []);
    await assert.rejects(store.get("bob", id), /not found/);
    await assert.rejects(store.cancel("bob", id), /not found/);
    await assert.rejects(store.messages("bob", id), /not found/);
    await assert.rejects(store.delete("bob", id), /not found/);
    const lease = await store.claim("alice", id);
    assert.ok(lease);
    await store.saveMessages("alice", id, [
      { id: "1", role: "user", content: "Example" },
    ]);
    await store.delete("alice", id);
    await assert.rejects(store.saveMessages("alice", id, []), /not found/);
    await assert.rejects(
      store.save(lease, { progress: 100, stage: "Ready" }),
      /cancelled/,
    );
    assert.deepEqual(await store.list("alice"), []);
    assert.deepEqual(await second.query("SELECT * FROM conversations"), []);
  } finally {
    await second.close();
    if (
      !resolve(directory).startsWith(resolve(tmpdir()) + "\\") &&
      !resolve(directory).startsWith(resolve(tmpdir()) + "/")
    )
      throw new Error("Unsafe test cleanup");
    await rm(directory, { recursive: true });
  }
});

test("initializing a legacy workspace preserves repository history", async () => {
  const db = await initializeDatabase(await openDatabase(":memory:"));
  try {
    const store = new WorkspaceStore(db);
    const previous = await store.create(
      "alice",
      "https://github.com/a/b",
      "a/b",
    );
    await db.query("DROP INDEX repositories_owner_url_hash");
    await db.query("ALTER TABLE repositories DROP COLUMN url_hash");

    await initializeDatabase(db);
    await initializeDatabase(db);

    assert.equal((await store.list("alice"))[0].id, previous.id);
    const next = await store.create("alice", "https://github.com/a/c", "a/c");
    assert.equal((await store.get("alice", next.id)).name, "a/c");
  } finally {
    await db.close();
  }
});

test("overlapping attempts can finish and rejected submissions preserve their reports", async () => {
  const db = await initializeDatabase(await openDatabase(":memory:"));
  try {
    await db.query(
      "CREATE UNIQUE INDEX repositories_owner_url_hash_unique ON repositories(owner_id, url_hash) WHERE status NOT IN ('queued', 'processing')",
    );
    await initializeDatabase(db);

    const store = new WorkspaceStore(db);
    const url = "https://github.com/a/b";
    const requestId = crypto.randomUUID();
    const first = await store.create("alice", url, "a/b", requestId);
    const second = await store.create("alice", url, "a/b");
    for (const attempt of [first, second]) {
      const lease = await store.claim("alice", attempt.id);
      assert.ok(lease);
      await store.save(lease, {
        progress: 100,
        stage: "Ready",
        status: "ready",
      });
    }

    assert.equal(
      (await store.create("alice", url, "a/b", requestId)).id,
      first.id,
    );
    await db.query("UPDATE quotas SET count = 30");
    await assert.rejects(store.create("alice", url, "a/b"), /limit reached/);
    assert.equal((await store.get("alice", first.id)).status, "ready");
    assert.equal((await store.get("alice", second.id)).status, "ready");
    assert.equal((await store.list("alice")).length, 1);
  } finally {
    await db.close();
  }
});

test("private history encrypts repository identifiers and conversations for their owner", async () => {
  const db = await initializeDatabase(await openDatabase(":memory:"));
  try {
    const encryption = new HistoryEncryption("ab".repeat(32));
    const store = new WorkspaceStore({ ...db, historyEncryption: encryption });
    const { id } = await store.create("alice", "https://github.com/a/b", "a/b");
    const [row] = await db.query("SELECT * FROM repositories");
    assert.notEqual(row.url, "https://github.com/a/b");
    assert.notEqual(row.name, "a/b");
    assert.notEqual(
      row.url_hash,
      createHash("sha256").update("https://github.com/a/b").digest("hex"),
    );
    assert.throws(() => encryption.open("bob", id, "name", String(row.name)));
    assert.throws(() => encryption.open("alice", id, "url", String(row.name)));
    const messages = [{ id: "1", role: "user", content: "Private" }] as const;
    await store.saveMessages("alice", id, [...messages]);
    const [conversation] = await db.query("SELECT messages FROM conversations");
    assert.doesNotMatch(String(conversation.messages), /Private/);
    assert.throws(() =>
      encryption.open("bob", id, "messages", String(conversation.messages)),
    );
    assert.deepEqual(await store.messages("alice", id), messages);
    await assert.rejects(store.messages("bob", id), /not found/);
    await store.saveMessages("alice", id, []);
    assert.deepEqual(await store.messages("alice", id), []);
    await store.saveMessages("alice", id, [...messages]);
    assert.equal((await store.list("alice"))[0].name, "a/b");
    assert.deepEqual(await store.list("bob"), []);
    await store.delete("alice", id);
    assert.deepEqual(await db.query("SELECT * FROM repositories"), []);
    assert.deepEqual(await db.query("SELECT * FROM conversations"), []);
  } finally {
    await db.close();
  }
});

test("job claims are exclusive; cancellation prevents late worker writes", async () => {
  const db = await initializeDatabase(await openDatabase(":memory:"));
  try {
    const store = new WorkspaceStore(db),
      repo = await store.create("alice", "https://github.com/a/b", "a/b");
    const claimed = await store.claim("alice", repo.id);
    assert.ok(claimed);
    assert.equal(await store.claim("alice", repo.id), null);
    await store.cancel("alice", repo.id);
    await assert.rejects(
      store.save(claimed, { progress: 100, stage: "Ready", status: "ready" }),
      /cancelled/,
    );
    assert.equal((await store.get("alice", repo.id)).status, "cancelled");
  } finally {
    await db.close();
  }
});

test("durable quotas and conversation leases isolate users", async () => {
  const db = await initializeDatabase(await openDatabase(":memory:"));
  try {
    const store = new WorkspaceStore(db);
    await store.quota("alice", "chat", 1, 60000);
    await assert.rejects(store.quota("alice", "chat", 1, 60000), /limit/);
    await store.quota("bob", "chat", 1, 60000);
    const release = await store.lockChat("alice", "repo");
    await assert.rejects(store.lockChat("alice", "repo"), /already/);
    await release();
    const releaseAgain = await store.lockChat("alice", "repo");
    await releaseAgain();
  } finally {
    await db.close();
  }
});
