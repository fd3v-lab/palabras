import Dexie, { type Table } from 'dexie';
import type { WordState } from './srs';
import type { SentenceState } from './sentences';
import type { ConjugationState, DrillMode } from './conjugationDrill';
import { DEFAULT_SETTINGS, type SessionSettings } from './session';
import { MAX_MISTAKES } from './sync/merge';

export type VoicePref = 'es-ES' | 'es-MX' | 'auto';

export type SpeechEngine = 'neural' | 'browser';

export interface Settings {
  id: 'settings';
  newPerSession: number;
  reviewsPerSession: number;
  sentencesPerSession: number;
  speechOn: boolean;
  voicePref: VoicePref;
  maxTries: number;
  speechEngine: SpeechEngine;
  piperVoice: string;
  /** Playback speed for spoken Spanish (1 = normal). */
  speechRate: number;
  conjugationDrill: DrillMode;
  includeVosotros: boolean;
}

/** One wrong attempt (word, sentence or conjugation row). */
export interface MistakeEntry {
  id?: number;
  at: number; // ms timestamp
  kind: 'word' | 'sentence' | 'conjugation';
  /** word id / sentence id / `lemma|tense|person` */
  itemKey: string;
  prompt: string;
  given: string;
  expected: string;
  outcome: string;
}

export interface SessionLogEntry {
  id?: number;
  completedAt: number; // ms timestamp
  newWords: number;
  correct: number;
  total: number;
}

export const DEFAULT_APP_SETTINGS: Settings = {
  id: 'settings',
  ...DEFAULT_SETTINGS,
  speechOn: true,
  voicePref: 'auto',
  maxTries: 3,
  speechEngine: 'neural',
  piperVoice: 'es_ES-davefx-medium',
  speechRate: 0.85,
  conjugationDrill: 'always',
  includeVosotros: false,
};

export class PalabrasDB extends Dexie {
  wordStates!: Table<WordState, number>;
  sentenceStates!: Table<SentenceState, string>;
  settings!: Table<Settings, string>;
  sessionLog!: Table<SessionLogEntry, number>;
  conjugationStates!: Table<ConjugationState, string>;
  mistakes!: Table<MistakeEntry, number>;

  constructor() {
    super('palabras');
    this.version(1).stores({
      wordStates: 'id, due, introduced',
      sentenceStates: 'id',
      settings: 'id',
      sessionLog: '++id, completedAt',
    });
    // v2: adds conjugationStates; existing tables and data are kept as-is.
    this.version(2).stores({
      wordStates: 'id, due, introduced',
      sentenceStates: 'id',
      settings: 'id',
      sessionLog: '++id, completedAt',
      conjugationStates: 'id',
    });
    // v3: adds the mistakes log; existing tables and data are kept as-is.
    this.version(3).stores({
      wordStates: 'id, due, introduced',
      sentenceStates: 'id',
      settings: 'id',
      sessionLog: '++id, completedAt',
      conjugationStates: 'id',
      mistakes: '++id, at',
    });
  }
}

export const db = new PalabrasDB();

export async function getSettings(): Promise<Settings> {
  const existing = await db.settings.get('settings');
  if (existing) {
    // Old versions persisted mic keys; they are simply dropped.
    const { showMic: _a, autoCheckSpoken: _b, ...rest } = existing as Settings & { showMic?: unknown; autoCheckSpoken?: unknown };
    return { ...DEFAULT_APP_SETTINGS, ...rest };
  }
  await db.settings.put(DEFAULT_APP_SETTINGS);
  return DEFAULT_APP_SETTINGS;
}

export async function saveSettings(patch: Partial<Omit<Settings, 'id'>>): Promise<Settings> {
  const current = await getSettings();
  const next: Settings = { ...current, ...patch };
  await db.settings.put(next);
  return next;
}

export async function getSessionSettings(): Promise<SessionSettings> {
  const s = await getSettings();
  return {
    newPerSession: s.newPerSession,
    reviewsPerSession: s.reviewsPerSession,
    sentencesPerSession: s.sentencesPerSession,
  };
}

export async function getAllWordStates(): Promise<Map<number, WordState>> {
  const all = await db.wordStates.toArray();
  return new Map(all.map((s) => [s.id, s]));
}

export async function getAllSentenceStates(): Promise<Map<string, SentenceState>> {
  const all = await db.sentenceStates.toArray();
  return new Map(all.map((s) => [s.id, s]));
}

export async function saveWordState(state: WordState): Promise<void> {
  await db.wordStates.put(state);
}

export async function getAllConjugationStates(): Promise<Map<string, ConjugationState>> {
  const all = await db.conjugationStates.toArray();
  return new Map(all.map((s) => [s.id, s]));
}

export async function saveConjugationState(state: ConjugationState): Promise<void> {
  await db.conjugationStates.put(state);
}

export async function saveSentenceState(state: SentenceState): Promise<void> {
  await db.sentenceStates.put(state);
}

export async function logSession(entry: Omit<SessionLogEntry, 'id'>): Promise<void> {
  await db.sessionLog.add(entry);
}

export async function getSessionDates(): Promise<number[]> {
  const all = await db.sessionLog.toArray();
  return all.map((e) => e.completedAt);
}

export interface ExportedProgress {
  version: 1;
  exportedAt: number;
  wordStates: WordState[];
  sentenceStates: SentenceState[];
  settings: Settings;
  sessionLog: SessionLogEntry[];
  conjugationStates?: ConjugationState[];
  mistakes?: MistakeEntry[];
}

/** Settings for export: legacy keys dropped. Sync config/token live outside the settings table. */
export function publicSettings(s: Settings): Settings {
  const { showMic: _a, autoCheckSpoken: _b, ...rest } = s as Settings & { showMic?: unknown; autoCheckSpoken?: unknown };
  return rest;
}

export async function exportProgress(): Promise<ExportedProgress> {
  const [wordStates, sentenceStates, settings, sessionLog, conjugationStates, mistakes] = await Promise.all([
    db.wordStates.toArray(),
    db.sentenceStates.toArray(),
    getSettings(),
    db.sessionLog.toArray(),
    db.conjugationStates.toArray(),
    db.mistakes.toArray(),
  ]);
  return {
    version: 1,
    exportedAt: Date.now(),
    wordStates,
    sentenceStates,
    settings: publicSettings(settings),
    sessionLog,
    conjugationStates,
    mistakes,
  };
}

const ALL_TABLES = () => [db.wordStates, db.sentenceStates, db.settings, db.sessionLog, db.conjugationStates, db.mistakes];

export async function importProgress(data: ExportedProgress): Promise<void> {
  await db.transaction('rw', ALL_TABLES(), async () => {
    await db.wordStates.clear();
    await db.sentenceStates.clear();
    await db.sessionLog.clear();
    await db.conjugationStates.clear();
    await db.mistakes.clear();
    if (data.wordStates?.length) await db.wordStates.bulkPut(data.wordStates);
    if (data.sentenceStates?.length) await db.sentenceStates.bulkPut(data.sentenceStates);
    if (data.sessionLog?.length) await db.sessionLog.bulkAdd(data.sessionLog.map(({ id: _id, ...rest }) => rest));
    if (data.conjugationStates?.length) await db.conjugationStates.bulkPut(data.conjugationStates);
    if (data.mistakes?.length) await db.mistakes.bulkAdd(data.mistakes.slice(-MAX_MISTAKES).map(({ id: _id, ...rest }) => rest));
    if (data.settings) await db.settings.put(publicSettings(data.settings));
  });
}

export async function resetProgress(): Promise<void> {
  await db.transaction('rw', ALL_TABLES(), async () => {
    await db.wordStates.clear();
    await db.sentenceStates.clear();
    await db.sessionLog.clear();
    await db.conjugationStates.clear();
    await db.mistakes.clear();
    await db.settings.clear();
  });
}

/** Records a wrong attempt and keeps only the newest MAX_MISTAKES entries. */
export async function recordMistake(entry: Omit<MistakeEntry, 'id' | 'at'> & { at?: number }): Promise<void> {
  await db.mistakes.add({ ...entry, at: entry.at ?? Date.now() });
  const count = await db.mistakes.count();
  if (count > MAX_MISTAKES) {
    const oldest = await db.mistakes.orderBy('at').limit(count - MAX_MISTAKES).primaryKeys();
    await db.mistakes.bulkDelete(oldest);
  }
}
