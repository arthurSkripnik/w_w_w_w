// Runs from COROS by way of Intervals.icu. The page cannot reach intervals.icu (the artifact's CSP allows only its
// own services), so a scheduled cloud task runs tools/icu-sync.ts and leaves its writes in `sync/<time>` documents.
// This module applies those writes, shows the last result, and asks the task for a run now (Claude Code Remote
// connector, fire_trigger). The decisions (which days, which run is the session, stream facts) are in src/sync/plan.ts.
import { signal } from "@preact/signals";
import { getMcp, REMOTE, SYNC_TASK } from "../platform/claude";
import { database } from "./data";
import { COLLECTIONS } from "../data/schema";
import { ARCH_FROM, type Mode, type Write } from "../sync/plan";

export { ARCH_FROM };
export const SYNC_ERR: Record<string, string> = {
  server_not_connected: "Запит записано, він виконається з найближчою синхронізацією за розкладом (10:07 або 22:07)",
  needs_reauth: "Перепідключи Claude Code Remote у claude.ai → Settings → Connectors",
  approval_required: "Дозволь сторінці запускати завдання, коли Claude запитає",
  blocked_by_policy: "Запуск завдань заборонено налаштуваннями. Синхронізація йде за розкладом",
  rate_limited: "Забагато запитів. Спробуй через хвилину",
};

export type SyncState = { busy: boolean; text: string; ok?: boolean };
export const sync = signal<SyncState>({ busy: false, text: "" });
/** The newest result the task left, applied or not: when and what it found. */
export const lastSync = signal<{ at: string; text: string; ok: boolean } | null>(null);
const say = (text: string, busy = true, ok?: boolean) => { sync.value = { busy, text, ok }; };

type Inbox = { at: string; mode: Mode; ok: boolean; text: string; part?: number; parts?: number; writes?: Write[]; applied?: boolean };

/** Apply one inbox document: every run or journal entry checked against the schema; a bad one is skipped, not fatal. */
async function apply(id: string, doc: Inbox) {
  const db = database(); let bad = 0;
  for (const w of doc.writes ?? []) {
    try {
      if (w.op === "delete") { if (w.col === "runs") await db.doc(`runs/${w.id}`).delete(); continue; }
      if (w.col !== "runs" && w.col !== "journal") { bad++; continue; }
      const r = COLLECTIONS[w.col].safeParse(w.data);
      if (!r.success) { bad++; continue; }
      await db.doc(`${w.col}/${w.id}`).set(JSON.parse(JSON.stringify(r.data)));
    } catch { bad++; }
  }
  // keep the result line, drop the payload
  const { writes: _w, ...head } = doc;
  await db.doc(`sync/${id}`).set({ ...head, applied: true, ...(bad ? { bad } : {}) });
}

let watching = false, applying = false;
/** Listen for the task's results; apply new ones once (any open page may do it, the writes are idempotent). */
export function watchSync() {
  const db = database(); if (!db || watching) return; watching = true;
  db.collection("sync").limit(200).onSnapshot(async (snap: any) => {
    const docs: [string, Inbox][] = snap.docs.map((d: any) => [d.id, d.data() as Inbox]).sort((a: any, b: any) => a[0].localeCompare(b[0]));
    const newest = docs.at(-1)?.[1];
    if (newest) lastSync.value = { at: newest.at, text: newest.text, ok: newest.ok };
    if (applying) return; applying = true;
    try {
      const todo = docs.filter(([, d]) => !d.applied);
      if (todo.length) say("Записую пробіжки з Intervals.icu…");
      for (const [id, d] of todo) await apply(id, d);
      if (todo.length) say(newest!.text, false, newest!.ok);
      // keep the 20 newest result lines
      for (const [id] of docs.slice(0, -20)) await db.doc(`sync/${id}`).delete();
    } catch { say("Не вдалося записати пробіжки. Спробую при наступному відкритті", false, false); }
    finally { applying = false; }
  }, () => { /* no sync collection yet: nothing to show */ });
}

/** Ask the scheduled task to run now. The result arrives as a `sync/…` document in a few minutes. */
async function requestSync(mode: Mode, what: string) {
  if (sync.value.busy) return;
  if (!database()) { say("Синхронізація працює лише на сторінці в claude.ai", false, false); return; }
  say("Запускаю синхронізацію…");
  try {
    // the task takes its mode from this document (a project task cannot be fired with text); without the connector
    // the request waits for the next scheduled run
    await database().doc("syncreq/next").set({ mode, at: new Date().toISOString() });
    const mcp = await getMcp();
    if (!mcp) throw Object.assign(new Error("no mcp"), { code: "server_not_connected" });
    await mcp.callTool(REMOTE, "fire_trigger", { trigger_id: SYNC_TASK });
    say(`Запит надіслано: ${what}. Результат з'явиться тут за кілька хвилин`, false, true);
  } catch (e: any) { say(SYNC_ERR[e?.code] ?? "Запит записано, він виконається з найближчою синхронізацією за розкладом (10:07 або 22:07)", false, false); }
}

/** Every past plan day that is not settled yet (all of them with redo), plus runs on days with no session. */
export const syncPlan = (redo = false) => requestSync(redo ? "redo" : "plan", redo ? "перерахунок усіх днів" : "нові пробіжки");
/** One day, from its card. */
export const pullDay = (date: string) => requestSync(`day:${date}`, "пробіжка за цей день");
/** Runs from 18.12.2024 to the day before the plan, summary only. */
export const syncArchive = () => requestSync("archive", "архів");
