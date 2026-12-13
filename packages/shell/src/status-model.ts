/**
 * What the status card (M11) shows, read from Home Assistant's state and
 * entity registry only. Kept apart from status-card.ts (which defines custom
 * elements on import) so it can be tested on its own.
 *
 * The vault's sensors are found through the registry, not by entity id:
 * users rename entity ids, but the platform, translation key and device stay.
 */
import { isThemeId, type ThemeId } from '@haskp/core/theme';
import { translator } from './i18n';
import type { Hass } from './hass';

export const STATUS_TYPE = 'ha-secure-keypass-status-card';
export const STATUS_EDITOR_TYPE = 'ha-secure-keypass-status-card-editor';
/** Must match DOMAIN in const.py. */
const PLATFORM = 'ha_secure_keypass';

export interface StatusConfig {
  type: string;
  title?: string;
  /** The vault's Security score sensor; empty = the first published vault. */
  entity?: string;
  /** M11 step 4: this card's theme; missing = the user's KeyPass look. */
  theme?: ThemeId;
}

interface HassState {
  state: string;
  attributes?: Record<string, unknown>;
}

interface HassEntity {
  entity_id: string;
  device_id?: string | null;
  platform?: string;
  translation_key?: string | null;
}

/** The parts of `hass` the status card reads, besides the shell's own. */
export interface StatusHass extends Hass {
  states?: Record<string, HassState>;
  entities?: Record<string, HassEntity>;
  callService?(domain: string, service: string, data: Record<string, unknown>): Promise<unknown>;
}

export interface StatusView {
  /** undefined: no score sensor (statistics are off); null: not reported yet. */
  score?: number | null;
  weak: number | null;
  reused: number | null;
  expired: number | null;
  /** Milliseconds since the epoch, or null. */
  nextExpiry: number | null;
  lockEntity: string | null;
}

const ENTITY_ID_RE = /^sensor\.[a-z0-9_]+$/;

/** Checks a card configuration; throws the message Home Assistant shows. */
export function checkStatusConfig(config: unknown): StatusConfig {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    throw new Error(translator.t('card.bad_config'));
  }
  const raw = config as Record<string, unknown>;
  if (raw.title !== undefined && typeof raw.title !== 'string') {
    throw new Error(translator.t('card.bad_config'));
  }
  if (
    raw.entity !== undefined &&
    raw.entity !== '' &&
    (typeof raw.entity !== 'string' || !ENTITY_ID_RE.test(raw.entity))
  ) {
    throw new Error(translator.t('card.bad_config'));
  }
  const result: StatusConfig = {
    type: typeof raw.type === 'string' ? raw.type : `custom:${STATUS_TYPE}`,
  };
  if (typeof raw.title === 'string' && raw.title.trim()) result.title = raw.title.trim();
  if (typeof raw.entity === 'string' && raw.entity) result.entity = raw.entity;
  if (raw.theme !== undefined && raw.theme !== '' && !isThemeId(raw.theme)) {
    throw new Error(translator.t('card.bad_config'));
  }
  if (isThemeId(raw.theme)) result.theme = raw.theme;
  return result;
}

function ours(hass: StatusHass): HassEntity[] {
  return Object.values(hass.entities ?? {}).filter((entity) => entity.platform === PLATFORM);
}

/** Every vault's Security score sensor, in registry order. */
export function statusEntities(hass: StatusHass): string[] {
  return ours(hass)
    .filter((entity) => entity.translation_key === 'score')
    .map((entity) => entity.entity_id);
}

function count(hass: StatusHass, entityId: string | undefined): number | null {
  const value = entityId ? Number(hass.states?.[entityId]?.state) : NaN;
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

/** What the card shows now. */
export function findStatus(hass: StatusHass, config: StatusConfig): StatusView {
  const entities = ours(hass);
  const lock = entities.find(
    (entity) => entity.translation_key === 'lock_all' && entity.entity_id.startsWith('button.'),
  );
  const view: StatusView = {
    weak: null,
    reused: null,
    expired: null,
    nextExpiry: null,
    lockEntity: lock?.entity_id ?? null,
  };
  const scoreId = config.entity ?? statusEntities(hass)[0];
  const score = scoreId ? hass.entities?.[scoreId] : undefined;
  if (!scoreId || !score || score.platform !== PLATFORM || !hass.states?.[scoreId]) return view;

  const sibling = (key: string): string | undefined =>
    entities.find(
      (entity) => entity.device_id === score.device_id && entity.translation_key === key,
    )?.entity_id;
  const value = count(hass, scoreId);
  view.score = value === null ? null : Math.min(value, 100);
  view.weak = count(hass, sibling('weak'));
  view.reused = count(hass, sibling('reused'));
  view.expired = count(hass, sibling('expired'));
  const expiryId = sibling('next_expiry');
  const expiry = expiryId ? Date.parse(hass.states?.[expiryId]?.state ?? '') : NaN;
  view.nextExpiry = Number.isFinite(expiry) ? expiry : null;
  return view;
}

/** The ring's colour band, as the panel's header band (core reports/score.ts). */
export function scoreBand(score: number | null): 'none' | 'low' | 'fair' | 'good' {
  if (score === null) return 'none';
  if (score < 50) return 'low';
  if (score < 75) return 'fair';
  return 'good';
}
