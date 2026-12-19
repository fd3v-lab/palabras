// Device-local sync configuration (localStorage). Never exported, never synced.
import type { HandledRequest } from './merge';

const KEY = 'palabras.sync.v1';

export interface SyncConfig {
  repo: string; // owner/repo
  branch: string;
  token: string;
  /** undefined = default (on once configured) */
  auto?: boolean;
  deviceId: string;
  lastSyncedAt?: number;
  lastError?: string;
  handledRequests: HandledRequest[];
}

function randomId(): string {
  const a = new Uint8Array(4);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function loadSyncConfig(): SyncConfig {
  let stored: Partial<SyncConfig> = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* ignore */
  }
  const cfg: SyncConfig = {
    repo: stored.repo ?? '',
    branch: stored.branch || 'main',
    token: stored.token ?? '',
    auto: stored.auto,
    deviceId: stored.deviceId || randomId(),
    lastSyncedAt: stored.lastSyncedAt,
    lastError: stored.lastError,
    handledRequests: stored.handledRequests ?? [],
  };
  if (!stored.deviceId) saveSyncConfig(cfg);
  return cfg;
}

export function saveSyncConfig(patch: Partial<SyncConfig>): SyncConfig {
  let current: Partial<SyncConfig> = {};
  try {
    current = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* ignore */
  }
  const next = { ...current, ...patch };
  localStorage.setItem(KEY, JSON.stringify(next));
  return loadSyncConfig();
}

export function isConfigured(cfg: SyncConfig): boolean {
  return /^[\w.-]+\/[\w.-]+$/.test(cfg.repo.trim()) && cfg.token.trim().length > 0;
}

export function isAutoOn(cfg: SyncConfig): boolean {
  return cfg.auto !== false;
}
