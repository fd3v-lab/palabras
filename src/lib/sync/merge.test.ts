import { describe, it, expect } from 'vitest';
import {
  applyReviewRequests,
  buildProgressData,
  mergeProgress,
  parseReviewRequests,
  sanitizeSettings,
  serializeProgress,
  type ProgressData,
} from './merge';
import { createWordState } from '../srs';
import type { MistakeEntry } from '../db';

const word = (id: number, over: Record<string, unknown> = {}) => ({ ...createWordState(id, 0), introduced: true, ...over });

function data(over: Partial<ProgressData> = {}): ProgressData {
  return {
    version: 1,
    exportedAt: 0,
    deviceId: 'a',
    wordStates: [],
    sentenceStates: [],
    conjugationStates: [],
    sessionLog: [],
    mistakes: [],
    settings: { maxTries: 3 },
    handledRequests: [],
    ...over,
  };
}

const mk = (at: number, given = 'x'): MistakeEntry => ({ at, kind: 'word', itemKey: '1', prompt: 'p', given, expected: 'e', outcome: 'wrong' });

describe('mergeProgress', () => {
  it('keeps the record with the later lastSeen', () => {
    const local = data({ wordStates: [word(1, { lastSeen: 100, reps: 9 }), word(2, { lastSeen: 500, reps: 1 })] });
    const remote = data({ wordStates: [word(1, { lastSeen: 200, reps: 2 }), word(2, { lastSeen: 400, reps: 8 }), word(3, { lastSeen: 1 })] });
    const m = mergeProgress(local, remote);
    const by = new Map(m.wordStates.map((w) => [w.id, w]));
    expect(by.get(1)!.reps).toBe(2);
    expect(by.get(2)!.reps).toBe(1);
    expect(by.has(3)).toBe(true);
  });

  it('breaks lastSeen ties by reps, then prefers local', () => {
    const m = mergeProgress(
      data({ wordStates: [word(1, { lastSeen: 5, reps: 1 }), word(2, { lastSeen: 5, reps: 3, lapses: 1 })] }),
      data({ wordStates: [word(1, { lastSeen: 5, reps: 4 }), word(2, { lastSeen: 5, reps: 3, lapses: 7 })] }),
    );
    const by = new Map(m.wordStates.map((w) => [w.id, w]));
    expect(by.get(1)!.reps).toBe(4);
    expect(by.get(2)!.lapses).toBe(1);
  });

  it('merges sentence and conjugation states', () => {
    const m = mergeProgress(
      data({ sentenceStates: [{ id: 's', seen: 1, correct: 1, lastSeen: 1, userAccepted: [] }], conjugationStates: [{ id: 'tener|present', seen: 2, perfect: 0, lastSeen: 9, lastScore: 0.5 }] }),
      data({ sentenceStates: [{ id: 's', seen: 5, correct: 4, lastSeen: 2, userAccepted: [] }], conjugationStates: [{ id: 'tener|present', seen: 1, perfect: 1, lastSeen: 3, lastScore: 1 }] }),
    );
    expect(m.sentenceStates[0].seen).toBe(5);
    expect(m.conjugationStates[0].seen).toBe(2);
  });

  it('unions sessions and mistakes without duplicates and keeps local settings', () => {
    const s1 = { completedAt: 1, newWords: 1, correct: 1, total: 1 };
    const s2 = { completedAt: 2, newWords: 0, correct: 1, total: 2 };
    const m = mergeProgress(
      data({ sessionLog: [s1], mistakes: [mk(1), mk(2)], settings: { maxTries: 3 } }),
      data({ sessionLog: [{ ...s1 }, s2], mistakes: [mk(2), mk(3)], settings: { maxTries: 1 } }),
    );
    expect(m.sessionLog).toHaveLength(2);
    expect(m.mistakes.map((x) => x.at)).toEqual([1, 2, 3]);
    expect(m.settings.maxTries).toBe(3);
  });

  it('caps mistakes at 300 newest', () => {
    const many = Array.from({ length: 400 }, (_, i) => mk(i));
    const m = mergeProgress(data({ mistakes: many.slice(0, 200) }), data({ mistakes: many.slice(150) }));
    expect(m.mistakes).toHaveLength(300);
    expect(m.mistakes[299].at).toBe(399);
    expect(m.mistakes[0].at).toBe(100);
  });
});

describe('review requests', () => {
  const ids = new Map([['tener', [1]], ['ir', [2]]]);
  const reqs = parseReviewRequests({ requests: [{ lemma: 'tener', reason: 'weak', at: '2026-12-19T10:00:00Z' }, { lemma: 'ir', at: 't2' }, { bad: 1 }] });

  it('parses only well-formed requests', () => {
    expect(reqs).toHaveLength(2);
    expect(parseReviewRequests(null)).toEqual([]);
  });

  it('sets due=now for introduced words and records the handled keys', () => {
    const ws = [word(1, { due: 999999 }), word(2, { introduced: false, due: 999999 })];
    const r = applyReviewRequests(ws, reqs, [], ids, 1000);
    expect(r.wordStates.find((w) => w.id === 1)!.due).toBe(1000);
    expect(r.wordStates.find((w) => w.id === 2)!.due).toBe(999999);
    expect(r.applied.map((a) => a.key)).toEqual(['tener|2026-12-19T10:00:00Z']);
    expect(r.handled).toHaveLength(1);
  });

  it('applies each request only once', () => {
    const ws = [word(1, { due: 999999 })];
    const first = applyReviewRequests(ws, reqs, [], ids, 1000);
    const again = applyReviewRequests([{ ...first.wordStates[0], due: 5000 }], reqs, first.handled, ids, 2000);
    expect(again.applied).toHaveLength(0);
    expect(again.wordStates[0].due).toBe(5000);
  });

  it('applies a not-yet-introduced request later', () => {
    const first = applyReviewRequests([word(2, { introduced: false })], reqs, [], ids, 1);
    expect(first.applied).toHaveLength(0);
    const later = applyReviewRequests([word(2, { due: 50 })], reqs, first.handled, ids, 7);
    expect(later.applied.map((a) => a.lemma)).toEqual(['ir']);
  });
});

describe('secrets', () => {
  it('drops token-like and legacy settings keys', () => {
    const s = sanitizeSettings({ maxTries: 3, showMic: true, githubToken: 'ghp_x', syncRepo: 'a/b', speechOn: true });
    expect(Object.keys(s).sort()).toEqual(['maxTries', 'speechOn']);
  });

  it('never serialises the token', () => {
    const token = 'github_pat_SECRET123';
    const d = buildProgressData({
      now: 1,
      deviceId: 'dev',
      wordStates: [],
      sentenceStates: [],
      conjugationStates: [],
      sessionLog: [],
      mistakes: [],
      settings: { maxTries: 3, token, syncToken: token, showMic: true },
      handledRequests: [],
    });
    const text = serializeProgress(d);
    expect(text).not.toContain(token);
    expect(text).not.toContain('showMic');
    expect(JSON.parse(text).deviceId).toBe('dev');
  });
});
