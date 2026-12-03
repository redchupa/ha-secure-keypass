/**
 * Session PIN (PLAN.md §4.10, "PIN 재잠금 해제"). The engine seals the open
 * vault's composite key parts with the PIN (Argon2id + AES-GCM); this worker
 * keeps that bundle in `chrome.storage.session`: memory only, gone when the
 * browser closes, readable by extension pages and this worker only (the
 * access level is fixed to trusted contexts at start-up). Five wrong tries,
 * a remote "lock all", a new master key or signing out drop it. The "lock
 * all" count it was sealed under is kept with it: the engine refuses the PIN
 * once Home Assistant shows another "lock all", even one this browser missed.
 */
import {
  isSealedBundle,
  PIN_MAX_ATTEMPTS,
  type SealedBundle,
} from '@haskp/core/quickunlock/format';
import type { QuickState, VaultSummary } from '../shared/messages';

const PIN_KEY = 'pin';

export interface StoredPin {
  bundle: SealedBundle;
  /** "Lock all" count when the PIN was set (null: Home Assistant does not count). */
  lockSeq: number | null;
  attempts: number;
}

export async function loadPin(): Promise<StoredPin | null> {
  const stored: unknown = (await chrome.storage.session.get(PIN_KEY))[PIN_KEY];
  if (typeof stored !== 'object' || stored === null) return null;
  const { bundle, lockSeq, attempts } = stored as Record<string, unknown>;
  if (!isSealedBundle(bundle) || bundle.kind !== 'pin') return null;
  if (!Number.isSafeInteger(attempts) || (attempts as number) < 0) return null;
  if (lockSeq !== null && !(Number.isSafeInteger(lockSeq) && (lockSeq as number) >= 0)) return null;
  return { bundle, lockSeq: lockSeq as number | null, attempts: attempts as number };
}

export async function savePin(pin: StoredPin): Promise<void> {
  await chrome.storage.session.set({ [PIN_KEY]: pin });
}

/** Drops the PIN; with `vaultId`, only if it belongs to that vault. */
export async function clearPin(vaultId: string | null = null): Promise<void> {
  if (vaultId !== null) {
    const stored = await loadPin();
    if (stored && stored.bundle.vault_id !== vaultId) return;
  }
  await chrome.storage.session.remove(PIN_KEY);
}

/**
 * The PIN for the popup. With the vault list, a PIN sealed under an older
 * master key (`credentials_epoch` moved on) or for a removed vault is
 * dropped here instead of at the next try.
 */
export async function pinState(vaults: VaultSummary[] = []): Promise<QuickState['pin']> {
  const stored = await loadPin();
  if (!stored) return null;
  if (vaults.length > 0) {
    const vault = vaults.find((item) => item.vault_id === stored.bundle.vault_id);
    if (!vault || vault.credentials_epoch !== stored.bundle.epoch) {
      await clearPin();
      return null;
    }
  }
  return {
    vaultId: stored.bundle.vault_id,
    attemptsLeft: Math.max(0, PIN_MAX_ATTEMPTS - stored.attempts),
  };
}

/** Counts a wrong PIN; true when that was the last try (the PIN is gone). */
export async function failedPinAttempt(stored: StoredPin): Promise<boolean> {
  const attempts = stored.attempts + 1;
  if (attempts >= PIN_MAX_ATTEMPTS) {
    await clearPin();
    return true;
  }
  await savePin({ ...stored, attempts });
  return false;
}
