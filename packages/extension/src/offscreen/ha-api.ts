/**
 * Home Assistant REST calls made by the vault engine (PLAN.md §4.5, §4.9).
 *
 * Bodies are KDBX ciphertext. The access token comes from the service worker
 * on demand; a 401 triggers one forced refresh, then the service worker is
 * told the sign-in is gone. Server addresses are tried in order on network
 * errors (internal and external address of the same Home Assistant).
 */
import { toAccountLook, type AccountLook } from '@haskp/core/theme/custom';
import { isEnvelope, KEY_B64_RE, KEY_ID_RE, USER_ID_RE } from '@haskp/core/sharing/envelope';
import { ServerRolledBackError, type UploadResult, type VaultTransport } from '@haskp/core/sync';
import {
  ExtensionError,
  type AuthGrant,
  type VaultShare,
  type VaultSummary,
} from '../shared/messages';
import type { VaultCache } from './cache';

const API = '/api/ha_secure_keypass';
const META_TIMEOUT_MS = 15_000;
const BLOB_TIMEOUT_MS = 60_000;

export interface AuthSource {
  grant(force: boolean): Promise<AuthGrant>;
  unauthorized(): void;
}

export class ApiError extends ExtensionError {
  readonly status: number;
  readonly currentRevision: number | undefined;

  constructor(code: string, status: number, currentRevision?: number) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.currentRevision = currentRevision;
  }
}

/** Network-level failures and server errors that are worth retrying later. */
export function isTransient(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 0 || error.status >= 500 || error.code === 'rate_limited')
  );
}

/** The public half of the user's sharing key and the vault keeping the private half (M9). */
export interface SharingKeyInfo {
  key_id: string;
  public_key: string;
  vault_id: string;
}

/** The user's vaults and how many "lock all" requests reached the user so far. */
export interface VaultList {
  vaults: VaultSummary[];
  /** Null from an older Home Assistant integration that does not count them. */
  lockSeq: number | null;
  /** The user's Home Assistant id (envelopes are bound to it); null before M9. */
  userId?: string | null;
  /** The user's sharing key, if set up; null without one or before M9. */
  identity?: SharingKeyInfo | null;
  /** The account's look (M11 step 4); null from an older integration. */
  look?: AccountLook | null;
}

const VAULT_ID_RE = /^[0-9a-f]{32}$/;

function toShare(value: unknown): VaultShare | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  if (record.role !== 'owner' && record.role !== 'member') return undefined;
  const envelope = record.envelope;
  if (envelope !== null && envelope !== undefined && !isEnvelope(envelope)) return undefined;
  return { role: record.role, envelope: envelope ?? null };
}

/** A well-formed sharing key record, else null (the extension then opens no shared vault). */
export function toSharingKey(value: unknown): SharingKeyInfo | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  const { key_id: keyId, public_key: publicKey, vault_id: vaultId } = record;
  return typeof keyId === 'string' &&
    KEY_ID_RE.test(keyId) &&
    typeof publicKey === 'string' &&
    KEY_B64_RE.test(publicKey) &&
    typeof vaultId === 'string' &&
    VAULT_ID_RE.test(vaultId)
    ? { key_id: keyId, public_key: publicKey, vault_id: vaultId }
    : null;
}

export interface VaultApi {
  listVaults(): Promise<VaultList>;
  download(
    vaultId: string,
    knownRevision?: number,
  ): Promise<{ revision: number; data: ArrayBuffer } | null>;
  upload(vaultId: string, data: ArrayBuffer, ifMatch: number): Promise<UploadResult>;
}

function toSummary(value: unknown): VaultSummary | null {
  if (typeof value !== 'object' || value === null) return null;
  const record = value as Record<string, unknown>;
  if (
    typeof record.vault_id !== 'string' ||
    !/^[0-9a-f]{32}$/.test(record.vault_id) ||
    typeof record.label !== 'string' ||
    !Number.isSafeInteger(record.revision)
  ) {
    return null;
  }
  const epoch = record.credentials_epoch;
  const summary: VaultSummary = {
    vault_id: record.vault_id,
    label: record.label.slice(0, 100),
    revision: record.revision as number,
    credentials_epoch:
      Number.isSafeInteger(epoch) && (epoch as number) >= 0 ? (epoch as number) : 0,
  };
  if (typeof record.owner_user_id === 'string' && USER_ID_RE.test(record.owner_user_id)) {
    summary.owner_user_id = record.owner_user_id;
  }
  if (record.share !== null && record.share !== undefined) {
    // A shared vault never opens with a password: a share this client cannot
    // read leaves the vault out rather than offering it as a plain one.
    const share = toShare(record.share);
    if (!share) return null;
    summary.share = share;
  }
  return summary;
}

export class HaApi implements VaultApi {
  readonly #auth: AuthSource;
  readonly #fetch: typeof fetch;
  readonly #version: string;
  #preferred: string | undefined;

  constructor(auth: AuthSource, version: string, fetchImpl: typeof fetch = fetch.bind(globalThis)) {
    this.#auth = auth;
    this.#version = version;
    this.#fetch = fetchImpl;
  }

  async #send(
    grant: AuthGrant,
    path: string,
    init: RequestInit,
    timeoutMs: number,
  ): Promise<Response> {
    const servers =
      this.#preferred && grant.servers.includes(this.#preferred)
        ? [this.#preferred, ...grant.servers.filter((s) => s !== this.#preferred)]
        : grant.servers;
    if (servers.length === 0) throw new ApiError('not_configured', 0);
    for (const server of servers) {
      try {
        const response = await this.#fetch(new URL(path, server), {
          ...init,
          headers: {
            ...(init.headers as Record<string, string> | undefined),
            Authorization: `Bearer ${grant.accessToken}`,
            'X-HASKP-Client': 'extension',
            'X-HASKP-Client-Version': this.#version,
          },
          credentials: 'omit',
          cache: 'no-store',
          signal: AbortSignal.timeout(timeoutMs),
        });
        this.#preferred = server;
        return response;
      } catch {
        // Unreachable address: try the next one.
      }
    }
    throw new ApiError('offline', 0);
  }

  async #request(
    path: string,
    init: RequestInit = {},
    timeoutMs = META_TIMEOUT_MS,
  ): Promise<Response> {
    let grant = await this.#auth.grant(false);
    let response = await this.#send(grant, path, init, timeoutMs);
    if (response.status === 401) {
      grant = await this.#auth.grant(true);
      response = await this.#send(grant, path, init, timeoutMs);
      if (response.status === 401) {
        this.#auth.unauthorized();
        throw new ApiError('unauthorized', 401);
      }
    }
    return response;
  }

  static async #error(response: Response): Promise<ApiError> {
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    const code =
      typeof body.code === 'string' && /^[a-z_]{1,40}$/.test(body.code)
        ? body.code
        : `http_${response.status}`;
    const current = Number.isSafeInteger(body.current_revision)
      ? (body.current_revision as number)
      : undefined;
    return new ApiError(code, response.status, current);
  }

  async info(): Promise<Record<string, unknown>> {
    const response = await this.#request(`${API}/info`);
    if (!response.ok) throw await HaApi.#error(response);
    return (await response.json()) as Record<string, unknown>;
  }

  async listVaults(): Promise<VaultList> {
    const response = await this.#request(`${API}/vaults`);
    if (!response.ok) throw await HaApi.#error(response);
    const body = (await response.json()) as {
      vaults?: unknown;
      lock_seq?: unknown;
      user_id?: unknown;
      identity?: unknown;
      look?: unknown;
    };
    const vaults = Array.isArray(body.vaults)
      ? body.vaults.map(toSummary).filter((v): v is VaultSummary => v !== null)
      : [];
    const lockSeq =
      Number.isSafeInteger(body.lock_seq) && (body.lock_seq as number) >= 0
        ? (body.lock_seq as number)
        : null;
    const userId =
      typeof body.user_id === 'string' && USER_ID_RE.test(body.user_id) ? body.user_id : null;
    return {
      vaults,
      lockSeq,
      userId,
      identity: toSharingKey(body.identity),
      look: toAccountLook(body.look),
    };
  }

  /** Ciphertext and revision; null when `knownRevision` is still current (304). */
  async download(
    vaultId: string,
    knownRevision?: number,
  ): Promise<{ revision: number; data: ArrayBuffer } | null> {
    const headers: Record<string, string> = {};
    if (knownRevision !== undefined) headers['If-None-Match'] = `"${knownRevision}"`;
    const response = await this.#request(
      `${API}/vaults/${vaultId}/blob`,
      { headers },
      BLOB_TIMEOUT_MS,
    );
    if (response.status === 304) return null;
    if (!response.ok) throw await HaApi.#error(response);
    const revision = Number(response.headers.get('X-HASKP-Revision') ?? '');
    if (!Number.isSafeInteger(revision) || revision < 1)
      throw new ApiError('bad_response', response.status);
    return { revision, data: await response.arrayBuffer() };
  }

  async upload(vaultId: string, data: ArrayBuffer, ifMatch: number): Promise<UploadResult> {
    const response = await this.#request(
      `${API}/vaults/${vaultId}/blob`,
      {
        method: 'PUT',
        headers: { 'If-Match': `"${ifMatch}"`, 'Content-Type': 'application/octet-stream' },
        body: data,
      },
      BLOB_TIMEOUT_MS,
    );
    if (response.status === 412) {
      const error = await HaApi.#error(response);
      return {
        ok: false,
        reason: 'revision_conflict',
        currentRevision: error.currentRevision ?? ifMatch,
      };
    }
    if (!response.ok) throw await HaApi.#error(response);
    const record = (await response.json()) as { revision?: unknown };
    if (!Number.isSafeInteger(record.revision)) throw new ApiError('bad_response', response.status);
    return { ok: true, revision: record.revision as number };
  }
}

/**
 * SyncClient transport for one vault: downloads revalidate the cached copy
 * (304 → cache), and every copy that matches a server revision is cached.
 * Each vault list it reads (with the "lock all" count, shares and the
 * sharing key) goes to `onList`, which also caches it.
 */
export class HttpVaultTransport implements VaultTransport {
  readonly #api: VaultApi;
  readonly #cache: VaultCache;
  readonly #vaultId: string;
  readonly #now: () => number;
  readonly #onList: ((list: VaultList) => Promise<void>) | undefined;

  constructor(
    api: VaultApi,
    cache: VaultCache,
    vaultId: string,
    now: () => number = Date.now,
    onList?: (list: VaultList) => Promise<void>,
  ) {
    this.#api = api;
    this.#cache = cache;
    this.#vaultId = vaultId;
    this.#now = now;
    this.#onList = onList;
  }

  async latestRevision(): Promise<number> {
    const list = await this.#api.listVaults();
    const { vaults } = list;
    if (this.#onList) await this.#onList(list);
    else await this.#cache.putVaultList(vaults);
    const vault = vaults.find((item) => item.vault_id === this.#vaultId);
    if (!vault) throw new ApiError('not_found', 404);
    return vault.revision;
  }

  async download(): Promise<{ revision: number; data: ArrayBuffer }> {
    const cached = await this.#cache.getVault(this.#vaultId);
    const fresh = await this.#api.download(this.#vaultId, cached?.revision);
    if (!fresh) {
      if (!cached) throw new ApiError('bad_response', 304);
      return { revision: cached.revision, data: cached.data };
    }
    // The cached copy is the newest this browser has seen. An older server
    // copy (HA restored from a backup, a rollback) must not replace it
    // before the user chooses; dropping the cache entry is that choice.
    if (cached && fresh.revision < cached.revision) {
      throw new ServerRolledBackError(fresh.revision, cached.revision);
    }
    await this.#cache.putVault({
      vaultId: this.#vaultId,
      revision: fresh.revision,
      data: fresh.data.slice(0),
      cachedAt: this.#now(),
    });
    return fresh;
  }

  async upload(data: ArrayBuffer, ifMatchRevision: number): Promise<UploadResult> {
    const result = await this.#api.upload(this.#vaultId, data, ifMatchRevision);
    if (result.ok) {
      await this.#cache.putVault({
        vaultId: this.#vaultId,
        revision: result.revision,
        data: data.slice(0),
        cachedAt: this.#now(),
      });
    }
    return result;
  }
}
