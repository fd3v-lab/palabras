// Sync orchestration: pull + merge, push progress.json and summary.md.
// Never throws to callers; reports via a small status store.
import { useSyncExternalStore } from 'react';
import { db, exportProgress } from '../db';
import { sentences, words } from '../content';
import { updateFile, getFile, parseRepo, GithubError, type RepoConfig } from './github';
import {
  applyReviewRequests,
  buildProgressData,
  mergeProgress,
  MAX_MISTAKES,
  mistakeKey,
  parseProgress,
  parseReviewRequests,
  serializeProgress,
  sessionKey,
  trimMistakes,
  type ProgressData,
} from './merge';
import { buildSummary, fmtDateTime } from './summary';
import { isAutoOn, isConfigured, loadSyncConfig, saveSyncConfig, type SyncConfig } from './config';

export type SyncState = 'unconfigured' | 'idle' | 'syncing' | 'ok' | 'error' | 'offline';
export interface SyncStatus {
  state: SyncState;
  message: string;
}

let status: SyncStatus = { state: 'unconfigured', message: '' };
const listeners = new Set<() => void>();
function setStatus(s: SyncStatus) {
  status = s;
  listeners.forEach((l) => l());
}
export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => status,
  );
}

function repoConfig(cfg: SyncConfig): RepoConfig | null {
  const r = parseRepo(cfg.repo);
  return r && cfg.token ? { ...r, branch: cfg.branch || 'main', token: cfg.token.trim() } : null;
}

const idsByLemma = (() => {
  const m = new Map<string, number[]>();
  for (const w of words) m.set(w.lemma, [...(m.get(w.lemma) ?? []), w.id]);
  return m;
})();

async function readLocal(cfg: SyncConfig): Promise<ProgressData> {
  const ex = await exportProgress();
  return buildProgressData({
    now: Date.now(),
    deviceId: cfg.deviceId,
    wordStates: ex.wordStates,
    sentenceStates: ex.sentenceStates,
    conjugationStates: ex.conjugationStates ?? [],
    sessionLog: ex.sessionLog,
    mistakes: ex.mistakes ?? [],
    settings: ex.settings as unknown as Record<string, unknown>,
    handledRequests: cfg.handledRequests,
  });
}

/** Writes merged states into Dexie (adds missing sessions/mistakes, never deletes states). */
async function writeLocal(merged: ProgressData): Promise<void> {
  await db.transaction('rw', [db.wordStates, db.sentenceStates, db.conjugationStates, db.sessionLog, db.mistakes], async () => {
    await db.wordStates.bulkPut(merged.wordStates);
    await db.sentenceStates.bulkPut(merged.sentenceStates);
    await db.conjugationStates.bulkPut(merged.conjugationStates);
    const haveSessions = new Set((await db.sessionLog.toArray()).map(sessionKey));
    const newSessions = merged.sessionLog.filter((x) => !haveSessions.has(sessionKey(x)));
    if (newSessions.length) await db.sessionLog.bulkAdd(newSessions.map(({ id: _id, ...r }) => r));
    const haveMistakes = new Set((await db.mistakes.toArray()).map(mistakeKey));
    const newMistakes = merged.mistakes.filter((x) => !haveMistakes.has(mistakeKey(x)));
    if (newMistakes.length) {
      await db.mistakes.bulkAdd(newMistakes.map(({ id: _id, ...r }) => r));
      const all = await db.mistakes.toArray();
      const keep = new Set(trimMistakes(all, MAX_MISTAKES).map(mistakeKey));
      const drop = all.filter((m) => !keep.has(mistakeKey(m))).map((m) => m.id!);
      if (drop.length) await db.mistakes.bulkDelete(drop);
    }
  });
}

/** Pull remote progress + tutor requests into the local DB. Returns the number of review requests applied. */
async function pull(rc: RepoConfig, cfg: SyncConfig): Promise<number> {
  const remote = await getFile(rc, 'progress.json');
  let local = await readLocal(cfg);
  if (remote) local = mergeProgress(local, parseProgress(remote.content));

  let applied = 0;
  const reqFile = await getFile(rc, 'review-requests.json');
  if (reqFile) {
    let json: unknown = null;
    try {
      json = JSON.parse(reqFile.content);
    } catch {
      /* malformed tutor file: ignore */
    }
    const res = applyReviewRequests(local.wordStates, parseReviewRequests(json), local.handledRequests, idsByLemma, Date.now());
    local = { ...local, wordStates: res.wordStates, handledRequests: res.handled };
    applied = res.applied.length;
  }
  await writeLocal(local);
  saveSyncConfig({ handledRequests: local.handledRequests });
  return applied;
}

async function push(rc: RepoConfig, cfg: SyncConfig): Promise<void> {
  const now = Date.now();
  const local = await readLocal(loadSyncConfig());
  const msg = `Palabras sync ${fmtDateTime(now)} (device ${cfg.deviceId})`;
  await updateFile(
    rc,
    'progress.json',
    (existing) => {
      // Re-merge with whatever is remote right now (also on a conflict retry).
      const remote = existing ? parseProgress(existing) : null;
      return serializeProgress(mergeProgress({ ...local, exportedAt: Date.now() }, remote));
    },
    msg,
  );
  const summary = buildSummary({
    now,
    words,
    wordStates: local.wordStates,
    sentences,
    sentenceStates: local.sentenceStates,
    conjugationStates: local.conjugationStates,
    sessionLog: local.sessionLog,
    mistakes: local.mistakes,
    handled: local.handledRequests,
  });
  await updateFile(rc, 'summary.md', () => summary, msg);
}

function describe(e: unknown): string {
  if (e instanceof GithubError) return e.message;
  return 'Sync failed: ' + (e instanceof Error ? e.message.replace(/(ghp_|github_pat_)\w+/g, '***') : 'unknown error');
}

let running: Promise<void> | null = null;
let rerun = false;
let pendingPush = false;

/** Full sync (pull, then push unless `pushToo` is false). Safe to call anytime. */
export async function syncNow(opts: { pushToo?: boolean; force?: boolean } = {}): Promise<void> {
  const pushToo = opts.pushToo ?? true;
  if (running) {
    rerun = rerun || pushToo;
    return running;
  }
  const cfg = loadSyncConfig();
  const rc = repoConfig(cfg);
  if (!isConfigured(cfg) || !rc) {
    setStatus({ state: 'unconfigured', message: '' });
    return;
  }
  if (!opts.force && !isAutoOn(cfg)) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    pendingPush = pendingPush || pushToo;
    setStatus({ state: 'offline', message: 'Offline – will sync' });
    return;
  }
  running = (async () => {
    setStatus({ state: 'syncing', message: 'Syncing…' });
    try {
      const applied = await pull(rc, cfg);
      if (pushToo || applied > 0) await push(rc, loadSyncConfig());
      pendingPush = false;
      saveSyncConfig({ lastSyncedAt: Date.now(), lastError: undefined });
      setStatus({ state: 'ok', message: 'Synced' });
    } catch (e) {
      const message = describe(e);
      if (e instanceof GithubError && e.kind === 'network') {
        pendingPush = pendingPush || pushToo;
        saveSyncConfig({ lastError: message });
        setStatus({ state: 'offline', message: 'Offline – will sync' });
      } else {
        saveSyncConfig({ lastError: message });
        setStatus({ state: 'error', message });
      }
    } finally {
      running = null;
      if (rerun) {
        rerun = false;
        void syncNow({ pushToo: true, force: opts.force });
      }
    }
  })();
  return running;
}

let timer: ReturnType<typeof setTimeout> | undefined;
/** Debounced auto push (after a session / extra reviews). */
export function requestSync(delayMs = 3000): void {
  const cfg = loadSyncConfig();
  if (!isConfigured(cfg) || !isAutoOn(cfg)) return;
  clearTimeout(timer);
  timer = setTimeout(() => void syncNow({ pushToo: true }), delayMs);
}

let started = false;
/** Call once at app start: initial status, pull on start, retry when back online. */
export function initSync(): void {
  if (started) return;
  started = true;
  refreshStatusFromConfig();
  window.addEventListener('online', () => {
    if (pendingPush) void syncNow({ pushToo: true });
  });
  window.addEventListener('offline', () => {
    if (isConfigured(loadSyncConfig())) setStatus({ state: 'offline', message: 'Offline – will sync' });
  });
  void syncNow({ pushToo: false });
}

export function refreshStatusFromConfig(): void {
  const cfg = loadSyncConfig();
  if (!isConfigured(cfg)) setStatus({ state: 'unconfigured', message: '' });
  else if (cfg.lastError) setStatus({ state: 'error', message: cfg.lastError });
  else if (cfg.lastSyncedAt) setStatus({ state: 'ok', message: 'Synced' });
  else setStatus({ state: 'idle', message: 'Not synced yet' });
}
