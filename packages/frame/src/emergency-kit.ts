/**
 * Emergency kit (M5, PLAN.md §4.10, §6): one printable sheet per vault with
 * what someone needs to open it without this panel — which file, whether a
 * key file is part of the key, and blank lines to write the master password
 * and the Home Assistant address on by hand.
 *
 * The kit never contains a secret: the frame does not keep the master
 * password, and the sheet only has blanks for it. Vault names come from the
 * server, so they are escaped (document) or set as text (DOM).
 */

export interface KitFacts {
  vaultLabel: string;
  vaultId: string;
  /** Date the kit was made, YYYY-MM-DD. */
  date: string;
  /** The composite key includes a key file. */
  keyFile: boolean;
}

export interface KitSheet {
  lang: string;
  title: string;
  intro: string;
  facts: [label: string, value: string][];
  /** Labels with an empty line to write on. */
  blanks: string[];
  sections: { heading: string; body: string }[];
  footer: string;
}

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** Where the integration keeps the encrypted file, relative to the HA config folder. */
export function serverPath(vaultId: string): string {
  return `ha_secure_keypass/vaults/${vaultId}/current.kdbx`;
}

export function buildKit(facts: KitFacts, t: Translate, lang: string): KitSheet {
  return {
    lang,
    title: t('kit.title'),
    intro: t('kit.intro'),
    facts: [
      [t('kit.vault_name'), facts.vaultLabel],
      [t('kit.vault_id'), facts.vaultId],
      [t('kit.created'), facts.date],
      [t('kit.key_file'), t(facts.keyFile ? 'kit.key_file_yes' : 'kit.key_file_no')],
      [t('kit.server_file'), serverPath(facts.vaultId)],
    ],
    blanks: [
      t('kit.ha_address'),
      t('kit.master_password'),
      ...(facts.keyFile ? [t('kit.key_file_location')] : []),
    ],
    sections: [
      { heading: t('kit.open_title'), body: t('kit.open_body') },
      { heading: t('kit.recover_title'), body: t('kit.recover_body') },
      { heading: t('kit.keep_title'), body: t('kit.keep_body') },
    ],
    footer: t('kit.footer'),
  };
}

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (char) => ESCAPES[char]!);
}

const STYLE = `
  body { font-family: system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans KR',
    'Apple SD Gothic Neo', sans-serif; color: #111; max-width: 720px; margin: 32px auto;
    padding: 0 24px; line-height: 1.5; }
  h1 { font-size: 22px; margin: 0 0 4px; }
  h2 { font-size: 16px; margin: 24px 0 6px; }
  table { border-collapse: collapse; width: 100%; margin: 16px 0; }
  th, td { text-align: start; vertical-align: top; padding: 6px 8px; border-bottom: 1px solid #ccc; }
  th { width: 34%; font-weight: 600; }
  td { word-break: break-all; font-family: ui-monospace, Consolas, monospace; font-size: 13px; }
  .blank { margin: 18px 0 6px; }
  .blank span { display: block; font-weight: 600; margin-bottom: 26px; }
  .blank hr { border: 0; border-bottom: 1px solid #333; margin: 0; }
  footer { margin-top: 28px; font-size: 12px; color: #555; }
`;

/** A standalone HTML document of the sheet (to save and print later). */
export function kitDocument(sheet: KitSheet): string {
  const facts = sheet.facts
    .map(([label, value]) => `<tr><th>${escape(label)}</th><td>${escape(value)}</td></tr>`)
    .join('');
  const blanks = sheet.blanks
    .map((label) => `<div class="blank"><span>${escape(label)}</span><hr></div>`)
    .join('');
  const sections = sheet.sections
    .map(({ heading, body }) => `<h2>${escape(heading)}</h2><p>${escape(body)}</p>`)
    .join('');
  return (
    `<!doctype html><html lang="${escape(sheet.lang)}"><head><meta charset="utf-8">` +
    `<meta name="referrer" content="no-referrer">` +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">` +
    `<title>${escape(sheet.title)}</title><style>${STYLE}</style></head><body>` +
    `<h1>${escape(sheet.title)}</h1><p>${escape(sheet.intro)}</p>` +
    `<table>${facts}</table>${blanks}${sections}` +
    `<footer>${escape(sheet.footer)}</footer></body></html>`
  );
}

/** The same sheet as DOM, for printing from the frame (text only, no markup). */
export function kitElement(sheet: KitSheet, doc: Document = document): HTMLElement {
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text?: string) => {
    const element = doc.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const root = make('section');
  root.className = 'print-kit';
  root.lang = sheet.lang;
  root.append(make('h1', sheet.title), make('p', sheet.intro));
  const table = make('table');
  for (const [label, value] of sheet.facts) {
    const row = make('tr');
    row.append(make('th', label), make('td', value));
    table.append(row);
  }
  root.append(table);
  for (const label of sheet.blanks) {
    const blank = make('div');
    blank.className = 'blank';
    blank.append(make('span', label), make('hr'));
    root.append(blank);
  }
  for (const { heading, body } of sheet.sections) root.append(make('h2', heading), make('p', body));
  root.append(make('footer', sheet.footer));
  return root;
}
