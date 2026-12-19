// Minimal GitHub contents-API client (browser, CORS). The token is only ever
// placed in the Authorization header; it is never logged or put in messages.

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

export interface RepoConfig {
  owner: string;
  repo: string;
  branch: string;
  token: string;
}

export type GithubErrorKind = 'auth' | 'notfound' | 'conflict' | 'network' | 'other';

export class GithubError extends Error {
  kind: GithubErrorKind;
  status: number;
  constructor(kind: GithubErrorKind, status: number, message: string) {
    super(message);
    this.name = 'GithubError';
    this.kind = kind;
    this.status = status;
  }
}

export function parseRepo(input: string): { owner: string; repo: string } | null {
  const m = input.trim().replace(/^https?:\/\/github\.com\//, '').replace(/\.git$/, '').replace(/\/$/, '').match(/^([\w.-]+)\/([\w.-]+)$/);
  return m ? { owner: m[1], repo: m[2] } : null;
}

export function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export function fromBase64(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ''));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

function headers(cfg: RepoConfig): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    Authorization: `Bearer ${cfg.token}`,
    'X-GitHub-Api-Version': '2022-11-28',
  };
}

function encodePath(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

async function request(fetchFn: FetchFn, url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetchFn(url, { ...init, cache: 'no-store' });
  } catch {
    throw new GithubError('network', 0, 'Network error: could not reach api.github.com.');
  }
}

async function failure(res: Response): Promise<GithubError> {
  let detail = '';
  try {
    const j = await res.json();
    if (j && typeof j.message === 'string') detail = j.message;
  } catch {
    /* ignore */
  }
  const s = res.status;
  if (s === 401) return new GithubError('auth', s, 'GitHub rejected the token (401). Check that it is correct and has not expired.');
  if (s === 403) {
    return new GithubError(
      'auth',
      s,
      'GitHub refused access (403). The token needs "Contents: Read and write" on this repository' + (detail ? ` (${detail})` : '') + '.',
    );
  }
  if (s === 404) return new GithubError('notfound', s, 'Not found (404). Check the repository name, branch and that the token can access it.');
  if (s === 409 || s === 422) return new GithubError('conflict', s, `Conflict (${s})${detail ? ': ' + detail : ''}.`);
  return new GithubError('other', s, `GitHub error ${s}${detail ? ': ' + detail : ''}.`);
}

export interface RemoteFile {
  content: string;
  sha: string;
}

/** Returns null when the file does not exist yet (404). */
export async function getFile(cfg: RepoConfig, path: string, fetchFn: FetchFn = fetch): Promise<RemoteFile | null> {
  const base = `https://api.github.com/repos/${cfg.owner}/${cfg.repo}`;
  const res = await request(fetchFn, `${base}/contents/${encodePath(path)}?ref=${encodeURIComponent(cfg.branch)}`, { headers: headers(cfg) });
  if (res.status === 404) return null; // file (or repo access) missing: caller creates it; a PUT then reports a real 404
  if (!res.ok) throw await failure(res);
  const j = await res.json();
  if (Array.isArray(j) || typeof j?.sha !== 'string') throw new GithubError('other', res.status, `${path} is not a file.`);
  if (j.encoding === 'base64' && typeof j.content === 'string' && (j.content !== '' || j.size === 0)) {
    return { content: fromBase64(j.content), sha: j.sha };
  }
  // Files over 1 MB come back without content: fetch the blob instead.
  const blobRes = await request(fetchFn, `${base}/git/blobs/${j.sha}`, { headers: headers(cfg) });
  if (!blobRes.ok) throw await failure(blobRes);
  const blob = await blobRes.json();
  return { content: fromBase64(String(blob.content ?? '')), sha: j.sha };
}

export async function putFile(
  cfg: RepoConfig,
  path: string,
  content: string,
  message: string,
  sha: string | undefined,
  fetchFn: FetchFn = fetch,
): Promise<void> {
  const body: Record<string, string> = { message, content: toBase64(content), branch: cfg.branch };
  if (sha) body.sha = sha;
  const res = await request(fetchFn, `https://api.github.com/repos/${cfg.owner}/${cfg.repo}/contents/${encodePath(path)}`, {
    method: 'PUT',
    headers: { ...headers(cfg), 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw await failure(res);
}

/**
 * Read-modify-write. `produce` gets the current remote text (null if missing)
 * and returns the new text, or null to skip the write. On a sha conflict
 * (409/422) the file is fetched again and `produce` re-run, once.
 * Returns true when a write happened.
 */
export async function updateFile(
  cfg: RepoConfig,
  path: string,
  produce: (existing: string | null) => string | null,
  message: string,
  fetchFn: FetchFn = fetch,
): Promise<boolean> {
  for (let attempt = 0; ; attempt++) {
    const existing = await getFile(cfg, path, fetchFn);
    const next = produce(existing?.content ?? null);
    if (next === null) return false;
    try {
      await putFile(cfg, path, next, message, existing?.sha, fetchFn);
      return true;
    } catch (e) {
      if (e instanceof GithubError && e.kind === 'conflict' && attempt === 0) continue;
      throw e;
    }
  }
}

export interface ConnectionInfo {
  fullName: string;
  isPrivate: boolean;
  canPush: boolean;
}

export async function testConnection(cfg: RepoConfig, fetchFn: FetchFn = fetch): Promise<ConnectionInfo> {
  const res = await request(fetchFn, `https://api.github.com/repos/${cfg.owner}/${cfg.repo}`, { headers: headers(cfg) });
  if (!res.ok) throw await failure(res);
  const j = await res.json();
  return { fullName: String(j.full_name ?? `${cfg.owner}/${cfg.repo}`), isPrivate: j.private === true, canPush: j.permissions?.push === true };
}
