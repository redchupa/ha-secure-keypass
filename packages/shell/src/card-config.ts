/**
 * The Lovelace card's configuration (M6), kept apart from card.ts (which
 * defines custom elements on import) so it can be tested on its own. The
 * configuration holds no secrets: an optional title and vault id.
 */
import { isVaultId } from '@haskp/core/frame-protocol';
import { DENSITIES, isThemeId, type CardLook, type Density, type ThemeId } from '@haskp/core/theme';
import { translator } from './i18n';

export const CARD_TYPE = 'ha-secure-keypass-card';
export const EDITOR_TYPE = 'ha-secure-keypass-card-editor';
/** Must match `PANEL_URL_PATH` in const.py. */
export const PANEL_PATH = '/secure-keypass';

export interface CardConfig {
  type: string;
  title?: string;
  vault_id?: string;
  /** M11 step 4: this card's theme and density; missing = the user's. */
  theme?: ThemeId;
  density?: Density;
}

/** The card's own look, as the frame takes it. */
export function lookOf(config: CardConfig): CardLook | undefined {
  const look: CardLook = {};
  if (config.theme) look.theme = config.theme;
  if (config.density) look.density = config.density;
  return Object.keys(look).length ? look : undefined;
}

/** Checks the card's `theme` and `density` (shared with the status card). */
export function checkLook(raw: Record<string, unknown>): CardLook {
  if (raw.theme !== undefined && raw.theme !== '' && !isThemeId(raw.theme)) {
    throw new Error(translator.t('card.bad_config'));
  }
  if (
    raw.density !== undefined &&
    raw.density !== '' &&
    !(DENSITIES as readonly unknown[]).includes(raw.density)
  ) {
    throw new Error(translator.t('card.bad_config'));
  }
  const look: CardLook = {};
  if (isThemeId(raw.theme)) look.theme = raw.theme;
  if ((DENSITIES as readonly unknown[]).includes(raw.density))
    look.density = raw.density as Density;
  return look;
}

/** Checks a card configuration; throws the message Home Assistant shows. */
export function checkConfig(config: unknown): CardConfig {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error(translator.t('card.bad_config'));
  }
  const raw = config as Record<string, unknown>;
  if (raw.title !== undefined && typeof raw.title !== 'string') {
    throw new Error(translator.t('card.bad_config'));
  }
  if (raw.vault_id !== undefined && raw.vault_id !== '' && !isVaultId(raw.vault_id)) {
    throw new Error(translator.t('card.bad_vault'));
  }
  const result: CardConfig = {
    type: typeof raw.type === 'string' ? raw.type : `custom:${CARD_TYPE}`,
  };
  if (typeof raw.title === 'string' && raw.title.trim()) result.title = raw.title.trim();
  if (typeof raw.vault_id === 'string' && raw.vault_id) result.vault_id = raw.vault_id;
  return { ...result, ...checkLook(raw) };
}
