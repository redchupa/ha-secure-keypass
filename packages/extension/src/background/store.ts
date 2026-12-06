/**
 * chrome.storage.local access for the service worker: settings and the Home
 * Assistant sign-in. Chrome keeps it to extension pages and the worker
 * (`setAccessLevel`, background/index.ts); Firefox has no access levels, and
 * its build runs no content scripts (build/firefox.mjs).
 */
import { sanitizeSettings, type ExtensionSettings } from '../shared/settings';
import type { TokenSet } from '../shared/oauth';

export interface StoredAuth {
  /** Origin the sign-in was made against (token endpoint for refreshes). */
  server: string;
  /** OAuth client id (`https://<extension id>.chromiumapp.org/`, Firefox: allizom.org), empty for pasted tokens. */
  clientId: string;
  kind: 'oauth' | 'token';
  tokens: TokenSet;
  deviceId: string | null;
  userName: string | null;
}

export async function loadSettings(): Promise<ExtensionSettings> {
  const { settings } = await chrome.storage.local.get('settings');
  return sanitizeSettings(settings);
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await chrome.storage.local.set({ settings: sanitizeSettings(settings) });
}

function isStoredAuth(value: unknown): value is StoredAuth {
  if (typeof value !== 'object' || value === null) return false;
  const auth = value as Record<string, unknown>;
  const tokens = auth.tokens as Record<string, unknown> | undefined;
  return (
    typeof auth.server === 'string' &&
    typeof auth.clientId === 'string' &&
    (auth.kind === 'oauth' || auth.kind === 'token') &&
    typeof tokens === 'object' &&
    tokens !== null &&
    typeof tokens.accessToken === 'string' &&
    typeof tokens.expiresAt === 'number'
  );
}

export async function loadAuth(): Promise<StoredAuth | null> {
  const { auth } = await chrome.storage.local.get('auth');
  return isStoredAuth(auth)
    ? { ...auth, deviceId: auth.deviceId ?? null, userName: auth.userName ?? null }
    : null;
}

export async function saveAuth(auth: StoredAuth): Promise<void> {
  await chrome.storage.local.set({ auth });
}

export async function clearAuth(): Promise<void> {
  await chrome.storage.local.remove('auth');
}
