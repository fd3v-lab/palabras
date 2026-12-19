import { useState } from 'react';
import { isAutoOn, isConfigured, loadSyncConfig, saveSyncConfig } from '../lib/sync/config';
import { parseRepo, testConnection, GithubError } from '../lib/sync/github';
import { refreshStatusFromConfig, syncNow, useSyncStatus } from '../lib/sync/engine';

function fmtTime(ms: number): string {
  return new Date(ms).toLocaleString();
}

export function GithubSyncSection() {
  const [cfg, setCfg] = useState(loadSyncConfig);
  const [showToken, setShowToken] = useState(false);
  const [testMsg, setTestMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useSyncStatus();

  function patch(p: Partial<typeof cfg>) {
    setCfg(saveSyncConfig(p));
    refreshStatusFromConfig();
  }

  async function runTest() {
    setTestMsg('');
    const repo = parseRepo(cfg.repo);
    if (!repo) return setTestMsg('Enter the repository as owner/repo, e.g. fd3v-lab/palabras-progress.');
    if (!cfg.token.trim()) return setTestMsg('Paste a token first.');
    setBusy(true);
    try {
      const info = await testConnection({ ...repo, branch: cfg.branch || 'main', token: cfg.token.trim() });
      setTestMsg(
        `${info.fullName}: ${info.isPrivate ? 'private' : 'PUBLIC (progress would be visible to everyone!)'}; ` +
          (info.canPush ? 'token can write.' : 'token is read-only — it needs Contents: Read and write.'),
      );
    } catch (e) {
      setTestMsg(e instanceof GithubError ? e.message : 'Connection test failed.');
    } finally {
      setBusy(false);
    }
  }

  async function runSync() {
    setBusy(true);
    try {
      await syncNow({ force: true });
      setCfg(loadSyncConfig());
    } finally {
      setBusy(false);
    }
  }

  const configured = isConfigured(cfg);
  const lastLine =
    status.state === 'error'
      ? `Error: ${status.message}`
      : cfg.lastSyncedAt
        ? `Last synced: ${fmtTime(cfg.lastSyncedAt)}`
        : 'Not synced yet';

  return (
    <section className="card stack" data-testid="github-sync">
      <h2 style={{ fontSize: '1.05rem', margin: 0 }}>GitHub sync</h2>
      <label className="stack" style={{ gap: '0.2rem' }}>
        Repository (owner/repo)
        <input type="text" placeholder="fd3v-lab/palabras-progress" value={cfg.repo} autoCapitalize="off" spellCheck={false} onChange={(e) => patch({ repo: e.target.value })} />
      </label>
      <label className="row" style={{ justifyContent: 'space-between' }}>
        Branch
        <input type="text" value={cfg.branch} spellCheck={false} onChange={(e) => patch({ branch: e.target.value })} style={{ width: 140 }} />
      </label>
      <label className="stack" style={{ gap: '0.2rem' }}>
        Token
        <div className="row">
          <input
            type={showToken ? 'text' : 'password'}
            placeholder="github_pat_…"
            value={cfg.token}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => patch({ token: e.target.value })}
            style={{ flex: 1, minWidth: 0 }}
          />
          <button type="button" className="btn btn-ghost" onClick={() => setShowToken((v) => !v)}>
            {showToken ? 'Hide' : 'Show'}
          </button>
        </div>
      </label>
      <button className="btn btn-block" onClick={runTest} disabled={busy}>
        Test connection
      </button>
      {testMsg && <div className="text-muted">{testMsg}</div>}
      <label className="row" style={{ justifyContent: 'space-between' }}>
        Auto-sync
        <input type="checkbox" checked={isAutoOn(cfg)} onChange={(e) => patch({ auto: e.target.checked })} />
      </label>
      <button className="btn btn-primary btn-block" onClick={runSync} disabled={busy || !configured}>
        {status.state === 'syncing' ? 'Syncing…' : 'Sync now'}
      </button>
      <div className="text-muted" data-testid="sync-status">
        {lastLine}
      </div>
      <ol className="text-muted" style={{ fontSize: '0.85rem', margin: 0, paddingLeft: '1.2rem' }}>
        <li>On github.com: Settings → Developer settings → Fine-grained tokens → Generate new token.</li>
        <li>Repository access: Only select repositories → palabras-progress (a private repo).</li>
        <li>Repository permissions: Contents → Read and write.</li>
        <li>Paste the token above. It is stored only on this device (never exported or synced).</li>
      </ol>
    </section>
  );
}
