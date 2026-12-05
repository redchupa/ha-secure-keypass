/** The parts of Home Assistant's `hass` object the shell and the card use. */
export interface HassConnection {
  subscribeMessage<T>(
    callback: (message: T) => void,
    message: Record<string, unknown>,
  ): Promise<() => Promise<void>>;
}

export interface Hass {
  language?: string;
  locale?: { language?: string };
  themes?: { darkMode?: boolean };
  /** The signed-in user (M9: shared vaults seal keys to a user id). */
  user?: { id?: string };
  connection: HassConnection;
  callWS<T>(message: Record<string, unknown>): Promise<T>;
  fetchWithAuth(path: string, init?: RequestInit): Promise<Response>;
}

/** Home Assistant's language for the UI (the user's profile first). */
export function hassLanguage(hass: Hass | undefined): string {
  return hass?.locale?.language ?? hass?.language ?? navigator.language ?? 'en';
}
