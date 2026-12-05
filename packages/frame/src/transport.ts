/**
 * VaultTransport over the shell link: the frame has no network access of its
 * own (CSP `connect-src 'none'`), so every request goes through the shell.
 */
import type { UploadResult, VaultTransport } from '@haskp/core/sync';
import { ShellError, type ShellLink } from './shell-link';
import { toVaultMeta, type Envelope, type VaultMeta } from '@haskp/core/frame-protocol';

export class PortTransport implements VaultTransport {
  readonly #link: ShellLink;
  readonly #vaultId: string;
  readonly #lastSyncedAt: () => number;
  /** Set after a master key change until an upload carrying it succeeds. */
  credentialsChanged = false;
  /** A shared vault's new key sealed to its people, sent with that upload (M9). */
  envelopes: Record<string, Envelope> | undefined;
  /** The server's metadata after the last successful upload. */
  lastMeta: VaultMeta | undefined;
  /**
   * After a download: the newer revision this browser saw before, when the
   * server's copy is older (M5 rollback warning); undefined otherwise.
   */
  olderThanSeen: number | undefined;

  constructor(link: ShellLink, vaultId: string, lastSyncedAt: () => number) {
    this.#link = link;
    this.#vaultId = vaultId;
    this.#lastSyncedAt = lastSyncedAt;
  }

  async latestRevision(): Promise<number> {
    const result = (await this.#link.ws('vaults/list')) as { vaults?: unknown[] };
    const meta = (result.vaults ?? [])
      .map(toVaultMeta)
      .find((vault) => vault?.vault_id === this.#vaultId);
    if (!meta) throw new ShellError('not_found', 404);
    return meta.revision;
  }

  async download(): Promise<{ revision: number; data: ArrayBuffer }> {
    const { revision, data, seen } = await this.#link.requestBlob(this.#vaultId);
    this.olderThanSeen = seen !== undefined && seen > revision ? seen : undefined;
    return { revision, data };
  }

  async upload(data: ArrayBuffer, ifMatchRevision: number): Promise<UploadResult> {
    try {
      const meta = await this.#link.upload(
        this.#vaultId,
        ifMatchRevision,
        data,
        this.#lastSyncedAt(),
        this.credentialsChanged,
        this.envelopes,
      );
      this.credentialsChanged = false;
      this.envelopes = undefined;
      this.lastMeta = meta;
      return { ok: true, revision: meta.revision };
    } catch (error) {
      if (error instanceof ShellError && error.code === 'revision_conflict') {
        return {
          ok: false,
          reason: 'revision_conflict',
          currentRevision: error.currentRevision ?? ifMatchRevision,
        };
      }
      throw error;
    }
  }
}
