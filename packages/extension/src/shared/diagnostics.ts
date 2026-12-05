/**
 * Diagnostics for a problem report (M7; KeePassXC-Browser keeps a debug log
 * instead, PARITY row 210). Invariant I6: nothing that identifies the user,
 * their Home Assistant or their vault. No addresses, tokens, user or device
 * names, vault ids or names, group ids, site names or entry counts: only
 * versions, states, yes/no, counts of settings, and switches and choices that
 * differ from the defaults.
 */
import type { IntegrationInfo, UiState } from './messages';
import { DEFAULT_SETTINGS, type ExtensionSettings } from './settings';

export interface DiagnosticsInput {
  version: string;
  testBuild: boolean;
  /** Browser name, major version and platform. */
  browser: string;
  /** The language the pages show. */
  uiLanguage: string;
  state: UiState;
  signIn: 'oauth' | 'token' | null;
  /** Addresses with host access granted. */
  serversAllowed: number;
  integration: IntegrationInfo | null;
}

/** Text settings that are a fixed choice, so their value says nothing about the user. */
const CHOICES: readonly (keyof ExtensionSettings)[] = [
  'language',
  'theme',
  'credentialSorting',
  'bannerPosition',
];

/** Switches and choices that differ from the defaults, as `name=value`. */
export function changedSettings(settings: ExtensionSettings): string[] {
  const changed: string[] = [];
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof ExtensionSettings)[]) {
    const fallback = DEFAULT_SETTINGS[key];
    const shown =
      typeof fallback === 'boolean' || typeof fallback === 'number' || CHOICES.includes(key);
    if (shown && settings[key] !== fallback) changed.push(`${key}=${String(settings[key])}`);
  }
  return changed;
}

const yes = (value: boolean): string => (value ? 'yes' : 'no');

/** Browser name, major version and platform, from User-Agent Client Hints. */
export function browserLabel(): string {
  const data = (
    navigator as Navigator & {
      userAgentData?: { brands?: { brand: string; version: string }[]; platform?: string };
    }
  ).userAgentData;
  const brand = data?.brands?.find((item) => !/not.?a.?brand|chromium/i.test(item.brand)) ??
    data?.brands?.find((item) => /chromium/i.test(item.brand)) ?? { brand: 'unknown', version: '' };
  return `${brand.brand} ${brand.version}`.trim() + ` / ${data?.platform || 'unknown'}`;
}

export function diagnosticsReport(input: DiagnosticsInput): string {
  const { settings, engine, quick } = input.state;
  const lines: [string, string][] = [
    ['extension', `${input.version}${input.testBuild ? ' (test build)' : ''}`],
    ['browser', input.browser],
    ['language', `${input.uiLanguage} (setting: ${settings.language})`],
    ['status', input.state.status],
    ['servers', `${settings.servers.length} (access allowed: ${input.serversAllowed})`],
    ['signed in', input.signIn ?? 'no'],
    ['vault chosen', yes(settings.vaultId !== null)],
    [
      'vault',
      engine
        ? [
            engine.unlocked ? 'unlocked' : 'locked',
            engine.offline ? 'offline copy' : 'online',
            `sync ${engine.sync}`,
            `unsynced changes ${yes(engine.pending)}`,
            ...(engine.pendingUnreadable ? ['unsynced changes unreadable'] : []),
          ].join(', ')
        : 'not running',
    ],
    // How many, never which (M9: linked and shared vaults open with the unlocked one).
    ['open vaults', String(engine?.openVaultIds.length ?? 0)],
    ['page integration', input.integration ? yes(input.integration.pages) : 'unknown'],
    [
      'HTTP authentication',
      input.integration
        ? `${yes(settings.httpAuth)} (permission ${yes(input.integration.httpAuth)})`
        : 'unknown',
    ],
    ['session PIN', yes(quick.pin !== null)],
    ['passkey vaults', String(quick.passkeyVaults.length)],
    ['site rules', String(settings.sitePreferences.length)],
    ['picked login fields', String(Object.keys(settings.customFields).length)],
    ['default group', settings.defaultGroup ? 'set' : 'default'],
    ['changed settings', changedSettings(settings).join(', ') || 'none'],
  ];
  return ['HA Secure KeyPass extension diagnostics', ...lines.map(([k, v]) => `${k}: ${v}`)].join(
    '\n',
  );
}
