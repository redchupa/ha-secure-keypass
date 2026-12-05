/**
 * Linked vaults: KeePassXC's AutoOpen (PLAN.md §4.4, M9).
 *
 * Entries in the root-level group "AutoOpen" whose URL is
 * `haskp://vault/<vault_id>` name another vault on the same Home Assistant
 * and carry its master password; opening this vault opens those as well.
 *
 * KeePassXC's rules (DatabaseWidget::processAutoOpen, openDatabaseFromEntry):
 *   - skip an entry without URL, or with neither password nor user name;
 *   - placeholders in the URL, password and user name are resolved;
 *   - the user name is the path of a key file. There are no files here, so
 *     such an entry is reported (`needsKeyFile`) instead of opened;
 *   - `IfDevice` names computers. Browsers have no such name: the field is
 *     kept untouched and ignored.
 * A `kdbx://` file URL (KeePassXC's own form) is not a vault here and is
 * skipped; KeePassXC in turn reports "Could not find database file" for
 * `haskp://` entries.
 */
import { resolvePlaceholders } from '../placeholders/index';
import { fieldValue } from './entry-data';
import { isInRecycleBin } from './groups';
import type { Kdbx, KdbxEntry, KdbxGroup } from './kdbx';

export const AUTO_OPEN_GROUP = 'AutoOpen';
export const VAULT_URL_PREFIX = 'haskp://vault/';
const VAULT_URL_RE = /^haskp:\/\/vault\/([0-9a-f]{32})\/?$/i;

export interface AutoOpenTarget {
  /** The entry that names the vault (its uuid id). */
  entryId: string;
  vaultId: string;
  password: string;
  /** The entry names a key file (KeePassXC's user name); it cannot be opened here. */
  needsKeyFile: boolean;
}

/** `haskp://vault/<vault_id>`, the URL that names a vault (KeePassXC's `kdbx://` form). */
export function vaultUrl(vaultId: string): string {
  return `${VAULT_URL_PREFIX}${vaultId}`;
}

/** The vault id in a `haskp://vault/` URL, or `null`. */
export function parseVaultUrl(url: string): string | null {
  const match = VAULT_URL_RE.exec(url.trim());
  return match ? match[1]!.toLowerCase() : null;
}

/** The root-level "AutoOpen" group (KeePassXC: findGroupByPath("/AutoOpen")). */
export function autoOpenGroup(db: Kdbx): KdbxGroup | undefined {
  return db.getDefaultGroup().groups.find((group) => group.name === AUTO_OPEN_GROUP);
}

function resolved(db: Kdbx, entry: KdbxEntry, field: string): string {
  return resolvePlaceholders(db, entry, fieldValue(entry, field));
}

/** The vaults this vault opens, in entry order, without duplicates. */
export function autoOpenTargets(db: Kdbx): AutoOpenTarget[] {
  const group = autoOpenGroup(db);
  if (!group || isInRecycleBin(db, group)) return [];
  const out: AutoOpenTarget[] = [];
  const seen = new Set<string>();
  for (const entry of group.entries) {
    const url = resolved(db, entry, 'URL');
    const password = resolved(db, entry, 'Password');
    const keyFile = resolved(db, entry, 'UserName');
    if (!url || (!password && !keyFile)) continue;
    const vaultId = parseVaultUrl(url);
    if (!vaultId || seen.has(vaultId)) continue;
    seen.add(vaultId);
    out.push({ entryId: entry.uuid.id, vaultId, password, needsKeyFile: keyFile !== '' });
  }
  return out;
}

/** The vault an entry's URL names (for "open this vault" on any entry), or `null`. */
export function entryVaultLink(db: Kdbx, entry: KdbxEntry): string | null {
  return parseVaultUrl(resolved(db, entry, 'URL'));
}
