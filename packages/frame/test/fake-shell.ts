/**
 * In-memory stand-in for the panel shell and the Home Assistant API, wired to
 * the frame code through a real MessageChannel. Records every message the
 * frame sends so tests can check invariant I2.
 *
 * M5: quick unlock records on the "server", a simulated passkey
 * authenticator (PRF = HMAC-SHA256 per credential), and the shell's memory of
 * the highest revision seen (rollback warnings).
 *
 * M6: statistics reports, the HIBP range proxy (canned ranges, errors,
 * delays) and the card policy of the real shell (card-policy.ts).
 */
import {
  DEFAULT_PREFS,
  parseFrameMessage,
  type FrameToShell,
  type InitMessage,
  type PendingStash,
  type Prefs,
  type QuickUnlockInfo,
  type ServerEvent,
  type ShellToFrame,
  type VaultMeta,
} from '../../core/src/frame-protocol';
import { allowedInMode, refusal } from '../../shell/src/card-policy';

interface StoredVault {
  meta: VaultMeta;
  data: ArrayBuffer;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function fromBase64(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const toBase64Url = (bytes: Uint8Array) =>
  toBase64(bytes).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');

export class FakeShell {
  readonly framePort: MessagePort;
  readonly #port: MessagePort;
  /** Raw messages received from the frame, in order. */
  readonly received: unknown[] = [];
  /** Messages that failed validation. */
  readonly invalid: unknown[] = [];
  readonly vaults = new Map<string, StoredVault>();
  readonly opened: string[] = [];
  readonly stashes = new Map<string, PendingStash>();
  prefs: Prefs = { ...DEFAULT_PREFS };
  offline = false;
  stashOnOffline = true;
  lockAllCalls = 0;
  /** Uploads that said they carry a new master key. */
  credentialUploads = 0;
  /** Backup ring per vault: earlier revisions, like the server keeps. */
  readonly backups = new Map<
    string,
    { revision: number; data: ArrayBuffer; created_at: string }[]
  >();
  /** Quick unlock records on the server (M5). */
  quick: QuickUnlockInfo[] = [];
  /**
   * The server filters records by epoch and drops them on a new master key.
   * Tests turn this off to check that the frame does not rely on it.
   */
  quickServerChecks = true;
  /** The shell's highest revision seen per vault (localStorage in the real shell). */
  readonly seen = new Map<string, number>();
  readonly accepted: { vault_id: string; revision: number }[] = [];
  /** Simulated authenticator: credential id → PRF key. */
  readonly authenticator = new Map<string, CryptoKey>();
  /** Every PRF output handed to the frame, to check none comes back out. */
  readonly prfOutputs: string[] = [];
  /** WebAuthn error code to answer with instead of a result. */
  webauthnError: string | null = null;
  /** `stats/report` payloads, in order (M6). */
  readonly statsReports: Record<string, unknown>[] = [];
  /** Answer `stats/report` with this error code instead (e.g. "not_published"). */
  statsError: string | null = null;
  /** HIBP: every prefix the frame asked for, and the canned range per prefix. */
  readonly hibpPrefixes: string[] = [];
  readonly hibpRanges = new Map<string, string>();
  /** HIBP: prefixes answered with `hibpErrorCode` instead of a range. */
  readonly hibpFailOn = new Set<string>();
  hibpErrorCode = 'network';
  /** HIBP: delay before each answer (ms), to stop a running check. */
  hibpDelayMs = 0;
  /** HIBP: the most range requests open at once. */
  hibpMaxInFlight = 0;
  #hibpInFlight = 0;
  /** Apply the real shell's card policy (the frame was started as a card). */
  cardPolicy = false;
  /** Messages the card policy refused. */
  readonly refused: FrameToShell[] = [];
  #nextId = 1;

  constructor() {
    const channel = new MessageChannel();
    this.#port = channel.port1;
    this.framePort = channel.port2;
    this.#port.onmessage = (event: MessageEvent) => this.#handle(event.data);
  }

  init(pending: PendingStash[] = [], extra: Partial<InitMessage> = {}): InitMessage {
    return {
      type: 'haskp:init',
      v: 1,
      language: 'en',
      theme: { dark: false, vars: {} },
      vaults: [...this.vaults.values()].map((vault) => vault.meta),
      pending,
      ...extra,
    };
  }

  /** The init a Lovelace card's shell sends: card mode, no pending stashes. */
  cardInit(vaultId?: string): InitMessage {
    this.cardPolicy = true;
    return this.init([], { mode: 'card', ...(vaultId ? { vault_id: vaultId } : {}) });
  }

  close(): void {
    this.#port.close();
  }

  post(message: ShellToFrame | Record<string, unknown>, transfer: Transferable[] = []): void {
    this.#port.postMessage(message, transfer);
  }

  event(data: ServerEvent): void {
    this.post({ type: 'event', data });
  }

  /** Simulates another client writing a new revision. */
  putRemote(vaultId: string, data: ArrayBuffer): number {
    const stored = this.vaults.get(vaultId)!;
    stored.data = data.slice(0);
    stored.meta = { ...stored.meta, revision: stored.meta.revision + 1, size: data.byteLength };
    return stored.meta.revision;
  }

  /** Simulates a server rollback (e.g. a restored backup). */
  setRevision(vaultId: string, revision: number): void {
    const stored = this.vaults.get(vaultId)!;
    stored.meta = { ...stored.meta, revision };
  }

  addVault(label: string, data: ArrayBuffer): VaultMeta {
    const vault_id = (this.#nextId++).toString(16).padStart(32, '0');
    const meta: VaultMeta = {
      vault_id,
      label,
      revision: 1,
      size: data.byteLength,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      kdbx: {
        version: '4.0',
        cipher: 'chacha20',
        kdf: 'argon2id',
        kdf_memory: 1024 * 1024,
        kdf_iterations: 1,
        kdf_parallelism: 1,
      },
      color: null,
      icon: null,
      credentials_epoch: 0,
    };
    this.vaults.set(vault_id, { meta, data: data.slice(0) });
    return meta;
  }

  #backup(vaultId: string): void {
    const stored = this.vaults.get(vaultId);
    if (!stored) return;
    const list = this.backups.get(vaultId) ?? [];
    list.push({
      revision: stored.meta.revision,
      data: stored.data.slice(0),
      created_at: new Date().toISOString(),
    });
    this.backups.set(vaultId, list);
  }

  #handle(raw: unknown): void {
    this.received.push(raw);
    const message = parseFrameMessage(raw);
    if (!message) {
      this.invalid.push(raw);
      return;
    }
    if (this.cardPolicy && !allowedInMode('card', message)) {
      this.refused.push(message);
      const reply = refusal(message);
      if (reply) this.post(reply);
      return;
    }
    this.#route(message);
  }

  #route(message: FrameToShell): void {
    switch (message.type) {
      case 'request_blob': {
        const stored = this.vaults.get(message.vault_id);
        if (this.offline) {
          this.post({ type: 'blob', req: message.req, ok: false, status: 0, code: 'offline' });
        } else if (!stored) {
          this.post({ type: 'blob', req: message.req, ok: false, status: 404, code: 'not_found' });
        } else {
          const copy = stored.data.slice(0);
          const revision = stored.meta.revision;
          const highest = this.seen.get(message.vault_id) ?? 0;
          if (highest <= revision) this.seen.set(message.vault_id, revision);
          this.post(
            {
              type: 'blob',
              req: message.req,
              ok: true,
              revision,
              data: copy,
              ...(highest > revision ? { seen: highest } : {}),
            },
            [copy],
          );
        }
        return;
      }
      case 'upload': {
        const stored = this.vaults.get(message.vault_id);
        if (this.offline) {
          if (this.stashOnOffline) {
            this.stashes.set(message.vault_id, {
              vault_id: message.vault_id,
              base_revision: message.if_match,
              last_synced_at: message.last_synced_at,
              stashed_at: Date.now(),
              data: message.data.slice(0),
            });
          }
          this.post({
            type: 'upload_result',
            req: message.req,
            ok: false,
            status: 0,
            code: 'offline',
            stashed: this.stashOnOffline,
          });
          return;
        }
        if (!stored) {
          this.post({
            type: 'upload_result',
            req: message.req,
            ok: false,
            status: 404,
            code: 'not_found',
          });
          return;
        }
        if (stored.meta.revision !== message.if_match) {
          this.post({
            type: 'upload_result',
            req: message.req,
            ok: false,
            status: 412,
            code: 'revision_conflict',
            current_revision: stored.meta.revision,
          });
          return;
        }
        this.stashes.delete(message.vault_id);
        this.#backup(message.vault_id);
        if (message.credentials_changed) this.credentialUploads++;
        stored.data = message.data.slice(0);
        stored.meta = {
          ...stored.meta,
          revision: stored.meta.revision + 1,
          size: message.data.byteLength,
          credentials_epoch: stored.meta.credentials_epoch + (message.credentials_changed ? 1 : 0),
        };
        if (message.credentials_changed && this.quickServerChecks) {
          this.quick = this.quick.filter((record) => record.vault_id !== message.vault_id);
        }
        this.#noteSeen(message.vault_id, stored.meta.revision);
        this.post({ type: 'upload_result', req: message.req, ok: true, vault: stored.meta });
        return;
      }
      case 'request_backup': {
        const backup = this.backups
          .get(message.vault_id)
          ?.find((item) => item.revision === message.revision);
        if (!backup) {
          this.post({ type: 'blob', req: message.req, ok: false, status: 404, code: 'not_found' });
          return;
        }
        const copy = backup.data.slice(0);
        this.post(
          { type: 'blob', req: message.req, ok: true, revision: backup.revision, data: copy },
          [copy],
        );
        return;
      }
      case 'create_vault': {
        const meta = this.addVault(message.label, message.data);
        this.#noteSeen(meta.vault_id, meta.revision);
        this.post({ type: 'upload_result', req: message.req, ok: true, vault: meta });
        return;
      }
      case 'ws_call': {
        const reply = (result: unknown) =>
          this.post({ type: 'ws_result', req: message.req, ok: true, result });
        if (this.offline) {
          this.post({ type: 'ws_result', req: message.req, ok: false, code: 'offline' });
          return;
        }
        switch (message.command) {
          case 'vaults/list':
            reply({ vaults: [...this.vaults.values()].map((vault) => vault.meta) });
            return;
          case 'prefs/get':
            reply({ prefs: this.prefs });
            return;
          case 'prefs/set':
            this.prefs = { ...this.prefs, ...(message.payload.prefs as Partial<Prefs>) };
            reply({ prefs: this.prefs });
            return;
          case 'lock_all':
            this.lockAllCalls++;
            reply({});
            return;
          case 'vaults/update': {
            const stored = this.vaults.get(message.payload.vault_id as string);
            if (!stored) return;
            const { vault_id: _id, ...patch } = message.payload;
            stored.meta = { ...stored.meta, ...(patch as Partial<VaultMeta>) };
            reply(stored.meta);
            return;
          }
          case 'vaults/backups': {
            const list = this.backups.get(message.payload.vault_id as string) ?? [];
            reply({
              backups: list.map(({ revision, data, created_at }) => ({
                revision,
                size: data.byteLength,
                created_at,
              })),
            });
            return;
          }
          case 'vaults/restore_backup': {
            const vaultId = message.payload.vault_id as string;
            const stored = this.vaults.get(vaultId)!;
            if (stored.meta.revision !== message.payload.base_revision) {
              this.post({
                type: 'ws_result',
                req: message.req,
                ok: false,
                code: 'revision_conflict',
              });
              return;
            }
            const backup = this.backups
              .get(vaultId)
              ?.find((b) => b.revision === message.payload.revision);
            if (!backup) {
              this.post({ type: 'ws_result', req: message.req, ok: false, code: 'not_found' });
              return;
            }
            this.#backup(vaultId);
            stored.data = backup.data.slice(0);
            stored.meta = { ...stored.meta, revision: stored.meta.revision + 1 };
            reply(stored.meta);
            this.event({
              event: 'vault_updated',
              vault_id: vaultId,
              revision: stored.meta.revision,
            });
            return;
          }
          case 'quick_unlock/list': {
            const vaultId = message.payload.vault_id as string | undefined;
            reply({
              passkeys: this.quick.filter(
                (record) =>
                  (!vaultId || record.vault_id === vaultId) &&
                  (!this.quickServerChecks ||
                    record.epoch === this.vaults.get(record.vault_id)?.meta.credentials_epoch),
              ),
            });
            return;
          }
          case 'quick_unlock/put': {
            const record = message.payload as unknown as Omit<QuickUnlockInfo, 'created_at'>;
            const stored = this.vaults.get(record.vault_id);
            const fail = (code: string) =>
              this.post({ type: 'ws_result', req: message.req, ok: false, code });
            if (!stored) return fail('not_found');
            if (record.epoch !== stored.meta.credentials_epoch) return fail('stale_epoch');
            const others = this.quick.filter(
              (item) =>
                !(item.vault_id === record.vault_id && item.credential_id === record.credential_id),
            );
            if (others.filter((item) => item.vault_id === record.vault_id).length >= 10) {
              return fail('quota_exceeded');
            }
            const saved = { ...record, created_at: new Date().toISOString() };
            this.quick = [...others, saved];
            reply(saved);
            return;
          }
          case 'stats/report':
            if (this.statsError) {
              this.post({ type: 'ws_result', req: message.req, ok: false, code: this.statsError });
              return;
            }
            this.statsReports.push({ ...message.payload });
            reply({});
            return;
          case 'quick_unlock/delete':
            this.quick = this.quick.filter(
              (item) =>
                !(
                  item.vault_id === message.payload.vault_id &&
                  item.credential_id === message.payload.credential_id
                ),
            );
            reply({});
            return;
        }
        return;
      }
      case 'open_url':
        this.opened.push(message.url);
        return;
      case 'stash_clear':
        this.stashes.delete(message.vault_id);
        return;
      case 'webauthn_create':
        void this.#webauthnCreate(message.req);
        return;
      case 'webauthn_get':
        void this.#webauthnGet(message.req, message.passkeys);
        return;
      case 'hibp_range':
        void this.#hibpRange(message.req, message.prefix);
        return;
      case 'accept_revision':
        this.seen.set(message.vault_id, message.revision);
        this.accepted.push({ vault_id: message.vault_id, revision: message.revision });
        return;
      case 'pong':
        return;
    }
  }

  async #hibpRange(req: number, prefix: string): Promise<void> {
    this.hibpPrefixes.push(prefix);
    this.hibpMaxInFlight = Math.max(this.hibpMaxInFlight, ++this.#hibpInFlight);
    if (this.hibpDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.hibpDelayMs));
    this.#hibpInFlight--;
    if (this.hibpFailOn.has(prefix)) {
      this.post({ type: 'hibp_range_result', req, ok: false, code: this.hibpErrorCode });
      return;
    }
    // Like the real API: padding lines with count 0 among the real ones.
    const body = [this.hibpRanges.get(prefix) ?? '', 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF:0']
      .filter(Boolean)
      .join('\n');
    this.post({ type: 'hibp_range_result', req, ok: true, body });
  }

  #noteSeen(vaultId: string, revision: number): void {
    if (revision > (this.seen.get(vaultId) ?? 0)) this.seen.set(vaultId, revision);
  }

  async #prf(credentialId: string, salt: string): Promise<string> {
    const key = this.authenticator.get(credentialId)!;
    const output = toBase64(
      new Uint8Array(await crypto.subtle.sign('HMAC', key, fromBase64(salt))),
    );
    this.prfOutputs.push(output);
    return output;
  }

  async #webauthnCreate(req: number): Promise<void> {
    if (this.webauthnError) {
      this.post({ type: 'webauthn_result', req, ok: false, code: this.webauthnError });
      return;
    }
    const credentialId = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
    const key = await crypto.subtle.generateKey({ name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    this.authenticator.set(credentialId, key);
    const salt = toBase64(crypto.getRandomValues(new Uint8Array(32)));
    this.post({
      type: 'webauthn_result',
      req,
      ok: true,
      credential_id: credentialId,
      prf_salt: salt,
      prf_output: await this.#prf(credentialId, salt),
    });
  }

  async #webauthnGet(
    req: number,
    passkeys: { credential_id: string; prf_salt: string }[],
  ): Promise<void> {
    const passkey = passkeys.find((item) => this.authenticator.has(item.credential_id));
    if (this.webauthnError || !passkey) {
      this.post({
        type: 'webauthn_result',
        req,
        ok: false,
        code: this.webauthnError ?? 'not_allowed',
      });
      return;
    }
    this.post({
      type: 'webauthn_result',
      req,
      ok: true,
      credential_id: passkey.credential_id,
      prf_salt: passkey.prf_salt,
      prf_output: await this.#prf(passkey.credential_id, passkey.prf_salt),
    });
  }
}

/** Resolves after pending message deliveries and microtasks. */
export async function settle(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 5));
}
