/**
 * The daily fuse's row as `wrangler dev` stores it (local only): the Fuse Durable Object's SQLite
 * file under global-setup's --persist-to dir, key "count" of its KV table, V8-serialized. Read
 * directly so a test can check what REACHED the fuse object, independently of the Worker's own
 * logs (PR #20 review: a reset's reserve cut in flight by ctx.abort()).
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deserialize } from "node:v8";

export interface FuseRow {
  day: string;
  n: number;
  ip: Record<string, number>;
}

export function readFuseRow(persistDir: string): FuseRow | null {
  const dir = join(persistDir, "v3", "do", "gtp-live-dev-Fuse");
  let files: string[];
  try {
    files = readdirSync(dir).filter((f) => /^[0-9a-f]{64}\.sqlite$/.test(f));
  } catch {
    return null;
  }
  for (const f of files) {
    const db = new DatabaseSync(join(dir, f), { readOnly: true });
    try {
      const row = db.prepare("SELECT value FROM _cf_KV WHERE key = 'count'").get() as { value: Uint8Array } | undefined;
      if (row) {
        const v = deserialize(Buffer.from(row.value)) as Partial<FuseRow>;
        return { day: v.day ?? "", n: v.n ?? 0, ip: v.ip ?? {} };
      }
    } finally {
      db.close();
    }
  }
  return null;
}
