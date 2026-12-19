import { describe, it, expect, vi } from 'vitest';
import { fromBase64, GithubError, getFile, parseRepo, testConnection, toBase64, updateFile, type RepoConfig } from './github';

const cfg: RepoConfig = { owner: 'me', repo: 'prog', branch: 'main', token: 'github_pat_SECRET' };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const file = (text: string, sha: string) => json(200, { sha, encoding: 'base64', content: toBase64(text), size: text.length });

describe('helpers', () => {
  it('round-trips UTF-8 base64', () => {
    const t = 'año — ¿cómo estás? 🎉';
    expect(fromBase64(toBase64(t))).toBe(t);
  });
  it('parses repo strings', () => {
    expect(parseRepo('fd3v-lab/palabras-progress')).toEqual({ owner: 'fd3v-lab', repo: 'palabras-progress' });
    expect(parseRepo('https://github.com/a/b.git')).toEqual({ owner: 'a', repo: 'b' });
    expect(parseRepo('nope')).toBeNull();
  });
});

describe('updateFile', () => {
  it('creates the file on 404 (no sha)', async () => {
    const calls: { url: string; init?: RequestInit }[] = [];
    const f = vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return init?.method === 'PUT' ? json(201, {}) : json(404, { message: 'Not Found' });
    });
    const wrote = await updateFile(cfg, 'progress.json', (e) => (e === null ? 'new' : 'x'), 'msg', f);
    expect(wrote).toBe(true);
    expect(calls[0].url).toContain('/repos/me/prog/contents/progress.json?ref=main');
    const body = JSON.parse(calls[1].init!.body as string);
    expect(body.sha).toBeUndefined();
    expect(body.branch).toBe('main');
    expect(fromBase64(body.content)).toBe('new');
  });

  it('updates with the existing sha', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) => (init?.method === 'PUT' ? json(200, {}) : file('old', 'abc')));
    await updateFile(cfg, 'summary.md', (e) => e + '+', 'm', f);
    const put = f.mock.calls.find((c) => c[1]?.method === 'PUT')!;
    const body = JSON.parse(put[1]!.body as string);
    expect(body.sha).toBe('abc');
    expect(fromBase64(body.content)).toBe('old+');
    expect((put[1]!.headers as Record<string, string>).Authorization).toBe('Bearer github_pat_SECRET');
  });

  it('retries once on a 409 conflict, re-reading and re-producing', async () => {
    let gets = 0;
    let puts = 0;
    const f = vi.fn(async (_u: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return ++puts === 1 ? json(409, { message: 'sha mismatch' }) : json(200, {});
      gets++;
      return gets === 1 ? file('v1', 's1') : file('v2', 's2');
    });
    const produce = vi.fn((e: string | null) => `merged(${e})`);
    await updateFile(cfg, 'progress.json', produce, 'm', f);
    expect(produce.mock.calls.map((c) => c[0])).toEqual(['v1', 'v2']);
    const last = JSON.parse(f.mock.calls.filter((c) => c[1]?.method === 'PUT')[1][1]!.body as string);
    expect(last.sha).toBe('s2');
  });

  it('gives up after one retry on repeated 422', async () => {
    const f = vi.fn(async (_u: string, init?: RequestInit) => (init?.method === 'PUT' ? json(422, { message: 'bad' }) : file('v', 's')));
    await expect(updateFile(cfg, 'p', () => 'x', 'm', f)).rejects.toMatchObject({ kind: 'conflict' });
    expect(f.mock.calls.filter((c) => c[1]?.method === 'PUT')).toHaveLength(2);
  });

  it('reports bad tokens clearly and never leaks the token', async () => {
    for (const status of [401, 403]) {
      const f = vi.fn(async () => json(status, { message: 'Bad credentials' }));
      const err = await getFile(cfg, 'p', f).catch((e) => e);
      expect(err).toBeInstanceOf(GithubError);
      expect(err.kind).toBe('auth');
      expect(err.message).not.toContain('SECRET');
    }
  });

  it('maps fetch failures to a network error', async () => {
    const f = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    await expect(getFile(cfg, 'p', f)).rejects.toMatchObject({ kind: 'network' });
  });
});

describe('testConnection', () => {
  it('reports privacy and push permission', async () => {
    const f = vi.fn(async () => json(200, { full_name: 'me/prog', private: true, permissions: { push: false } }));
    expect(await testConnection(cfg, f)).toEqual({ fullName: 'me/prog', isPrivate: true, canPush: false });
  });
});
