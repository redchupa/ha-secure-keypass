/**
 * The passkeys report, ported from KeePassXC
 * src/gui/reports/ReportsWidgetPasskeys.cpp (Copyright (C) KeePassXC Team,
 * GPL-2.0-or-later or GPL-3.0; this port is part of a GPL-3.0-or-later
 * work): every entry outside the recycle bin that holds a passkey private
 * key, with its path, passkey user name, relying party and URLs.
 */
import { resolvePlaceholders } from '../placeholders/index';
import {
  KPEX_PASSKEY_PRIVATE_KEY_PEM,
  KPEX_PASSKEY_RELYING_PARTY,
  passkeyUsername,
} from '../passkeys/entry';
import { fieldValue, isEntryExpired } from '../vault/entry-data';
import type { Kdbx } from '../vault/kdbx';
import { additionalUrls } from '../vault/logins';
import { hierarchy, liveEntries } from './walk';

export interface PasskeyReportItem {
  id: string;
  title: string;
  path: string;
  groupId: string;
  username: string;
  relyingParty: string;
  /** The URL and the additional URLs (`KP2A_URL*`), placeholders resolved. */
  urls: string[];
  expired: boolean;
}

/** PasskeyList: groups root first, recycle bin left out. */
export function passkeyReport(db: Kdbx, now = Date.now()): PasskeyReportItem[] {
  const items: PasskeyReportItem[] = [];
  for (const [entry, group] of liveEntries(db)) {
    if (!entry.fields.has(KPEX_PASSKEY_PRIVATE_KEY_PEM)) continue;
    const resolve = (text: string) => resolvePlaceholders(db, entry, text);
    const url = resolve(fieldValue(entry, 'URL'));
    items.push({
      id: entry.uuid.id,
      title: fieldValue(entry, 'Title'),
      path: hierarchy(group),
      groupId: group.uuid.id,
      username: passkeyUsername(entry),
      relyingParty: fieldValue(entry, KPEX_PASSKEY_RELYING_PARTY),
      urls: [
        ...(url ? [url] : []),
        ...additionalUrls(entry)
          .map(resolve)
          .filter((value) => value !== ''),
      ],
      expired: isEntryExpired(entry, now),
    });
  }
  return items;
}
