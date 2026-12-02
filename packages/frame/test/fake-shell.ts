/**
 * In-memory stand-in for the panel shell and the Home Assistant API, wired to
 * the frame code through a real MessageChannel. Records every message the
 * frame sends so tests can check invariant I2.
 */
import {
  DEFAULT_PREFS,
  parseFrameMessage,
  type FrameToShell,
  type InitMessage,
  type PendingStash,
  type Prefs,
  type ServerEvent,
  type ShellToFrame,
  type VaultMeta,
} from '../../core/src/frame-protocol';

interface StoredVault {
  meta: VaultMeta;
  data: ArrayBuffer;
}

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
  #nextId = 1;

  constructor() {
    const channel = new MessageChannel();
    this.#port = channel.port1;
    this.framePort = channel.port2;
    this.#port.onmessage = (event: MessageEvent) => this.#handle(event.data);
  }

  init(pending: PendingStash[] = []): InitMessage {
    return {
      type: 'haskp:init',
      v: 1,
      language: 'en',
      theme: { dark: false, vars: {} },
      vaults: [...this.vaults.values()].map((vault) => vault.meta),
      pending,
    };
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
          this.post(
            {
              type: 'blob',
              req: message.req,
              ok: true,
              revision: stored.meta.revision,
              data: copy,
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
        }
        return;
      }
      case 'open_url':
        this.opened.push(message.url);
        return;
      case 'stash_clear':
        this.stashes.delete(message.vault_id);
        return;
      case 'pong':
        return;
    }
  }
}

/** Resolves after pending message deliveries and microtasks. */
export async function settle(times = 3): Promise<void> {
  for (let i = 0; i < times; i++) await new Promise((resolve) => setTimeout(resolve, 5));
}
