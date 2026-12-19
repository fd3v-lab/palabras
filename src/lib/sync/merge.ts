// Pure merge / serialisation logic for progress sync. No I/O, no DOM.
import type { WordState } from '../srs';
import type { SentenceState } from '../sentences';
import type { ConjugationState } from '../conjugationDrill';
import type { MistakeEntry, SessionLogEntry, Settings } from '../db';

export const MAX_MISTAKES = 300;

export interface HandledRequest {
  /** `${lemma}|${at}` */
  key: string;
  lemma: string;
  reason?: string;
  at: string;
  handledAt: number;
}

export interface ReviewRequest {
  lemma: string;
  reason?: string;
  at: string;
}

/** What is written to progress.json. */
export interface ProgressData {
  version: 1;
  exportedAt: number;
  deviceId: string;
  wordStates: WordState[];
  sentenceStates: SentenceState[];
  conjugationStates: ConjugationState[];
  sessionLog: SessionLogEntry[];
  mistakes: MistakeEntry[];
  settings: Partial<Settings>;
  handledRequests: HandledRequest[];
}

interface Timed {
  lastSeen: number;
}

/** Later `lastSeen` wins; on a tie, more reps; on a further tie, the local record. */
function pickBetter<T extends Timed>(local: T | undefined, remote: T | undefined, reps: (x: T) => number): T | undefined {
  if (!local) return remote;
  if (!remote) return local;
  if (remote.lastSeen !== local.lastSeen) return remote.lastSeen > local.lastSeen ? remote : local;
  return reps(remote) > reps(local) ? remote : local;
}

function mergeRecords<T extends Timed>(local: T[], remote: T[], id: (x: T) => string | number, reps: (x: T) => number): T[] {
  const map = new Map<string | number, T>();
  for (const l of local) map.set(id(l), l);
  for (const r of remote) {
    const k = id(r);
    map.set(k, pickBetter(map.get(k), r, reps) as T);
  }
  return [...map.values()];
}

export const sessionKey = (s: SessionLogEntry): string => `${s.completedAt}|${s.newWords}|${s.correct}|${s.total}`;
export const mistakeKey = (m: MistakeEntry): string => `${m.at}|${m.kind}|${m.itemKey}|${m.given}`;

function unionBy<T>(a: T[], b: T[], key: (x: T) => string): T[] {
  const map = new Map<string, T>();
  for (const x of [...a, ...b]) if (!map.has(key(x))) map.set(key(x), x);
  return [...map.values()];
}

/** Newest `limit` mistakes, oldest first. */
export function trimMistakes(list: MistakeEntry[], limit = MAX_MISTAKES): MistakeEntry[] {
  return [...list].sort((x, y) => x.at - y.at).slice(-limit);
}

export function mergeHandled(a: HandledRequest[], b: HandledRequest[]): HandledRequest[] {
  return unionBy(a, b, (h) => h.key);
}

/** Merges remote progress into local. Settings always stay local. */
export function mergeProgress(local: ProgressData, remote: ProgressData | null | undefined): ProgressData {
  if (!remote) return local;
  return {
    ...local,
    wordStates: mergeRecords(local.wordStates, remote.wordStates ?? [], (w) => w.id, (w) => w.reps),
    sentenceStates: mergeRecords(local.sentenceStates, remote.sentenceStates ?? [], (s) => s.id, (s) => s.seen),
    conjugationStates: mergeRecords(local.conjugationStates, remote.conjugationStates ?? [], (c) => c.id, (c) => c.seen),
    sessionLog: unionBy(local.sessionLog, remote.sessionLog ?? [], sessionKey).sort((a, b) => a.completedAt - b.completedAt),
    mistakes: trimMistakes(unionBy(local.mistakes, remote.mistakes ?? [], mistakeKey)),
    handledRequests: mergeHandled(local.handledRequests, remote.handledRequests ?? []),
    settings: local.settings,
  };
}

export const requestKey = (r: ReviewRequest): string => `${r.lemma}|${r.at}`;

export function parseReviewRequests(json: unknown): ReviewRequest[] {
  const list = (json as { requests?: unknown })?.requests;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (r): r is ReviewRequest => !!r && typeof r.lemma === 'string' && typeof r.at === 'string' && r.lemma.length > 0,
  );
}

export interface ApplyResult {
  wordStates: WordState[];
  handled: HandledRequest[];
  /** Requests applied by this call. */
  applied: HandledRequest[];
}

/**
 * For each not-yet-handled request whose lemma matches an introduced word,
 * sets `due = now`. Requests for lemmas that are unknown or not introduced yet
 * stay unhandled (they can apply later).
 */
export function applyReviewRequests(
  wordStates: WordState[],
  requests: ReviewRequest[],
  handled: HandledRequest[],
  idsByLemma: ReadonlyMap<string, readonly number[]>,
  now: number,
): ApplyResult {
  const done = new Set(handled.map((h) => h.key));
  const byId = new Map(wordStates.map((w) => [w.id, w]));
  const applied: HandledRequest[] = [];
  for (const req of requests) {
    const key = requestKey(req);
    if (done.has(key)) continue;
    const ids = (idsByLemma.get(req.lemma) ?? []).filter((id) => byId.get(id)?.introduced);
    if (ids.length === 0) continue;
    for (const id of ids) byId.set(id, { ...byId.get(id)!, due: now });
    done.add(key);
    applied.push({ key, lemma: req.lemma, reason: req.reason, at: req.at, handledAt: now });
  }
  return { wordStates: [...byId.values()], handled: [...handled, ...applied], applied };
}

const LEGACY_SETTING_KEYS = ['showMic', 'autoCheckSpoken'];
const SECRET_KEY = /token|secret|password|authorization/i;

/** Drops legacy and secret-looking keys from settings before serialising. */
export function sanitizeSettings(settings: Record<string, unknown>): Partial<Settings> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(settings)) {
    if (LEGACY_SETTING_KEYS.includes(k) || SECRET_KEY.test(k) || k.startsWith('sync')) continue;
    out[k] = v;
  }
  return out as Partial<Settings>;
}

/** Strips DB auto-ids from session/mistake rows (ids differ per device). */
export function buildProgressData(input: {
  now: number;
  deviceId: string;
  wordStates: WordState[];
  sentenceStates: SentenceState[];
  conjugationStates: ConjugationState[];
  sessionLog: SessionLogEntry[];
  mistakes: MistakeEntry[];
  settings: Record<string, unknown>;
  handledRequests: HandledRequest[];
}): ProgressData {
  return {
    version: 1,
    exportedAt: input.now,
    deviceId: input.deviceId,
    wordStates: input.wordStates,
    sentenceStates: input.sentenceStates,
    conjugationStates: input.conjugationStates,
    sessionLog: input.sessionLog.map(({ id: _id, ...r }) => r),
    mistakes: trimMistakes(input.mistakes.map(({ id: _id, ...r }) => r)),
    settings: sanitizeSettings(input.settings),
    handledRequests: input.handledRequests,
  };
}

export function serializeProgress(data: ProgressData): string {
  return JSON.stringify({ ...data, exportedAtIso: new Date(data.exportedAt).toISOString() }, null, 2) + '\n';
}

export function parseProgress(text: string): ProgressData | null {
  try {
    const d = JSON.parse(text);
    if (!d || typeof d !== 'object' || !Array.isArray(d.wordStates)) return null;
    return {
      version: 1,
      exportedAt: d.exportedAt ?? 0,
      deviceId: d.deviceId ?? '',
      wordStates: d.wordStates,
      sentenceStates: d.sentenceStates ?? [],
      conjugationStates: d.conjugationStates ?? [],
      sessionLog: d.sessionLog ?? [],
      mistakes: d.mistakes ?? [],
      settings: d.settings ?? {},
      handledRequests: d.handledRequests ?? [],
    };
  } catch {
    return null;
  }
}
