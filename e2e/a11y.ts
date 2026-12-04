/**
 * Accessibility audit for the e2e tests (M7). The allowlist of dependencies
 * (PLAN.md appendix C) has no axe-core, so this checks what matters for the
 * panel, the card and the extension pages directly in the browser:
 *
 * - every control, link, frame, image and open dialog has an accessible name
 * - ARIA roles and attributes are known, references (`aria-labelledby`,
 *   `for`, ...) point at an element in the same tree, ids are unique,
 *   required parents exist (tab in tablist, option in listbox, ...)
 * - no control inside another control; lists hold list items
 * - text contrast as rendered, WCAG AA (4.5:1, large text 3:1), composited
 *   over every background up the flat tree, shadow roots included
 * - the document has a language and (top level) a title
 *
 * `tabThrough` presses Tab and checks that the focused element is visible
 * and has a focus indicator. Hidden content (`aria-hidden`, `inert`, closed
 * dialogs, not rendered) and disabled controls are skipped, as in WCAG.
 */
import { expect, type Frame, type FrameLocator, type Page } from '@playwright/test';

export interface Violation {
  rule: string;
  target: string;
  detail: string;
}

/** A page, a frame (`page.frames()`) or a frame locator. */
type Target = Page | Frame | FrameLocator;

/** Runs inside the page: everything it uses is defined in its body. */
function auditDocument(options: { topLevel: boolean }): Violation[] {
  const violations: Violation[] = [];

  const ROLES = new Set(
    (
      'alert alertdialog application article banner blockquote button caption cell checkbox ' +
      'code columnheader combobox complementary contentinfo definition deletion dialog ' +
      'directory document emphasis feed figure form generic grid gridcell group heading img ' +
      'insertion link list listbox listitem log main mark marquee math menu menubar menuitem ' +
      'menuitemcheckbox menuitemradio meter navigation none note option paragraph presentation ' +
      'progressbar radio radiogroup region row rowgroup rowheader scrollbar search searchbox ' +
      'separator slider spinbutton status strong subscript superscript switch tab table ' +
      'tablist tabpanel term textbox time timer toolbar tooltip tree treegrid treeitem'
    ).split(' '),
  );
  const ARIA = new Set(
    (
      'activedescendant atomic autocomplete braillelabel brailleroledescription busy checked ' +
      'colcount colindex colindextext colspan controls current describedby description details ' +
      'disabled dropeffect errormessage expanded flowto grabbed haspopup hidden invalid ' +
      'keyshortcuts label labelledby level live modal multiline multiselectable orientation ' +
      'owns placeholder posinset pressed readonly relevant required roledescription rowcount ' +
      'rowindex rowindextext rowspan selected setsize sort valuemax valuemin valuenow valuetext'
    ).split(' '),
  );
  const BOOLEAN_ARIA = [
    'aria-expanded',
    'aria-selected',
    'aria-hidden',
    'aria-disabled',
    'aria-modal',
  ];
  const TRISTATE_ARIA = ['aria-checked', 'aria-pressed'];
  const ID_REFS = [
    'aria-labelledby',
    'aria-describedby',
    'aria-controls',
    'aria-owns',
    'aria-activedescendant',
    'aria-errormessage',
    'aria-details',
    'aria-flowto',
  ];
  const PARENTS: Record<string, string[]> = {
    tab: ['tablist'],
    option: ['listbox', 'group'],
    menuitem: ['menu', 'menubar', 'group'],
    menuitemcheckbox: ['menu', 'menubar', 'group'],
    menuitemradio: ['menu', 'menubar', 'group'],
    treeitem: ['tree', 'group'],
    listitem: ['list', 'directory'],
  };
  const CONTROL_ROLES = new Set(
    (
      'button link checkbox radio switch tab menuitem menuitemcheckbox menuitemradio option ' +
      'combobox textbox searchbox slider spinbutton treeitem'
    ).split(' '),
  );

  const parentOf = (node: Node): Element | null => {
    const element = node as Element;
    if (element.assignedSlot) return element.assignedSlot;
    if (node.parentElement) return node.parentElement;
    const parent = node.parentNode;
    return parent instanceof ShadowRoot ? parent.host : null;
  };

  const describe = (element: Element): string => {
    const parts: string[] = [];
    let node: Element | null = element;
    for (let depth = 0; node && depth < 4; depth += 1) {
      let part = node.localName;
      if (node.id) part += `#${node.id}`;
      const classes = (node.getAttribute('class') ?? '').trim().split(/\s+/).filter(Boolean);
      if (classes.length) part += `.${classes.slice(0, 2).join('.')}`;
      parts.unshift(part);
      node = parentOf(node);
    }
    const text = (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
    return parts.join(' > ') + (text ? ` "${text}"` : '');
  };

  const report = (rule: string, element: Element, detail: string): void => {
    violations.push({ rule, target: describe(element), detail });
  };

  /** Hidden from everyone: aria-hidden, inert, closed dialog or not rendered. */
  const hidden = (element: Element): boolean => {
    for (let node: Element | null = element; node; node = parentOf(node)) {
      if (node.getAttribute('aria-hidden') === 'true') return true;
      if ((node as HTMLElement).inert) return true;
      if (node.localName === 'dialog' && !(node as HTMLDialogElement).open) return true;
    }
    return !element.checkVisibility({ visibilityProperty: true });
  };

  const disabled = (element: Element): boolean => {
    for (let node: Element | null = element; node; node = parentOf(node)) {
      if (node.getAttribute('aria-disabled') === 'true') return true;
      if ((node as HTMLButtonElement).disabled === true) return true;
    }
    return false;
  };

  const roleOf = (element: Element): string => {
    const explicit = element.getAttribute('role')?.trim().split(/\s+/)[0];
    if (explicit) return explicit;
    const name = element.localName;
    if (name === 'button' || name === 'summary') return 'button';
    if (name === 'a' && element.hasAttribute('href')) return 'link';
    if (name === 'select') return (element as HTMLSelectElement).multiple ? 'listbox' : 'combobox';
    if (name === 'textarea') return 'textbox';
    if (name === 'ul' || name === 'ol') return 'list';
    if (name === 'li') return 'listitem';
    if (name === 'dialog') return 'dialog';
    if (name === 'input') {
      const type = (element as HTMLInputElement).type;
      if (type === 'checkbox') return 'checkbox';
      if (type === 'radio') return 'radio';
      if (type === 'range') return 'slider';
      if (type === 'number') return 'spinbutton';
      if (['button', 'submit', 'reset', 'image', 'file', 'color'].includes(type)) return 'button';
      if (type === 'search') return 'searchbox';
      if (type === 'hidden') return '';
      return 'textbox';
    }
    return '';
  };

  const byId = (element: Element, id: string): Element | null =>
    (element.getRootNode() as Document | ShadowRoot).getElementById(id);

  /** Text alternative of content (name from content), skipping hidden parts. */
  const contentText = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) return node.textContent ?? '';
    if (!(node instanceof Element)) return '';
    if (node.getAttribute('aria-hidden') === 'true') return '';
    if (node instanceof HTMLElement && !node.checkVisibility()) return '';
    const label = node.getAttribute('aria-label');
    if (label?.trim()) return label;
    if (node.localName === 'img') return node.getAttribute('alt') ?? '';
    if (node.localName === 'svg') return node.querySelector('title')?.textContent ?? '';
    const children = node.shadowRoot ? [node.shadowRoot] : [];
    const nodes = [...children.flatMap((root) => [...root.childNodes]), ...node.childNodes];
    return nodes.map(contentText).join(' ');
  };

  const clean = (text: string): string => text.replace(/\s+/g, ' ').trim();

  const accessibleName = (element: Element): string => {
    const labelledby = element.getAttribute('aria-labelledby');
    if (labelledby) {
      const text = labelledby
        .split(/\s+/)
        .map((id) => byId(element, id))
        .map((target) => (target ? contentText(target) : ''))
        .join(' ');
      if (clean(text)) return clean(text);
    }
    const label = element.getAttribute('aria-label');
    if (label && clean(label)) return clean(label);
    const name = element.localName;
    if (name === 'input' || name === 'select' || name === 'textarea') {
      const input = element as HTMLInputElement;
      if (['button', 'submit', 'reset'].includes(input.type) && input.value) return input.value;
      const labels = [...(input.labels ?? [])].map(contentText).join(' ');
      if (clean(labels)) return clean(labels);
    }
    if (name === 'img') return clean(element.getAttribute('alt') ?? '');
    if (name === 'iframe') return clean(element.getAttribute('title') ?? '');
    const role = roleOf(element);
    if (CONTROL_ROLES.has(role) && !['textbox', 'searchbox', 'combobox'].includes(role)) {
      const text = clean(contentText(element));
      if (text) return text;
    }
    if (name === 'svg') return clean(element.querySelector('title')?.textContent ?? '');
    return clean(element.getAttribute('title') ?? element.getAttribute('placeholder') ?? '');
  };

  // ------------------------------------------------------------ colours

  type Color = [number, number, number, number];

  const parseColor = (value: string): Color | null => {
    let match = /^rgba?\(([^)]+)\)$/.exec(value);
    if (match) {
      const parts = match[1]!
        .split(/[\s,/]+/)
        .filter(Boolean)
        .map(Number);
      return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
    }
    match = /^color\(srgb ([^)]+)\)$/.exec(value);
    if (match) {
      const parts = match[1]!
        .split(/[\s/]+/)
        .filter(Boolean)
        .map(Number);
      return [parts[0]! * 255, parts[1]! * 255, parts[2]! * 255, parts[3] ?? 1];
    }
    return null;
  };

  const over = (top: Color, bottom: Color): Color => {
    const a = top[3] + bottom[3] * (1 - top[3]);
    if (a === 0) return [0, 0, 0, 0];
    const mix = (t: number, b: number): number => (t * top[3] + b * bottom[3] * (1 - top[3])) / a;
    return [mix(top[0], bottom[0]), mix(top[1], bottom[1]), mix(top[2], bottom[2]), a];
  };

  const luminance = ([r, g, b]: Color): number => {
    const linear = (value: number): number => {
      const c = value / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  };

  const ratio = (a: Color, b: Color): number => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light! + 0.05) / (dark! + 0.05);
  };

  /** The colour behind `element`, or null when an image or gradient is in the way. */
  const background = (element: Element): Color | null => {
    const layers: Color[] = [];
    for (let node: Element | null = element; node; node = parentOf(node)) {
      const style = getComputedStyle(node);
      if (style.backgroundImage !== 'none') return null;
      const color = parseColor(style.backgroundColor);
      if (color === null) return null;
      if (color[3] > 0) layers.push(color);
      if (color[3] >= 1) break;
    }
    let result: Color = [255, 255, 255, 1];
    for (const layer of layers.reverse()) result = over(layer, result);
    return result;
  };

  const opacity = (element: Element): number => {
    let value = 1;
    for (let node: Element | null = element; node; node = parentOf(node)) {
      value *= Number(getComputedStyle(node).opacity);
    }
    return value;
  };

  const checkContrast = (element: Element): void => {
    if (disabled(element)) return;
    const rect = element.getBoundingClientRect();
    if (rect.width <= 1 || rect.height <= 1) return;
    const style = getComputedStyle(element);
    if (style.clipPath !== 'none' && style.clipPath.includes('inset(50%')) return;
    const alpha = opacity(element);
    if (alpha < 0.1) return;
    const text = parseColor(style.color);
    const behind = background(element);
    if (!text || !behind) return;
    const shown = over([text[0], text[1], text[2], text[3] * alpha], behind);
    const size = Number.parseFloat(style.fontSize);
    const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
    const minimum = large ? 3 : 4.5;
    const value = ratio(shown, behind);
    if (value < minimum - 0.005) {
      report(
        'color-contrast',
        element,
        `${value.toFixed(2)}:1 < ${minimum}:1 (${style.color} on rgb(${behind
          .slice(0, 3)
          .map(Math.round)
          .join(', ')}), ${style.fontSize})`,
      );
    }
  };

  // ------------------------------------------------------------- walk

  const roots: (Document | ShadowRoot)[] = [document];
  const elements: Element[] = [];
  for (let i = 0; i < roots.length; i += 1) {
    const walker = document.createTreeWalker(roots[i]!, NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const element = node as Element;
      elements.push(element);
      if (element.shadowRoot) roots.push(element.shadowRoot);
    }
  }

  for (const root of roots) {
    const seen = new Map<string, number>();
    for (const element of root.querySelectorAll('[id]')) {
      seen.set(element.id, (seen.get(element.id) ?? 0) + 1);
    }
    for (const [id, count] of seen) {
      if (count > 1) {
        report('duplicate-id', root.querySelector(`[id="${CSS.escape(id)}"]`)!, `#${id} ×${count}`);
      }
    }
  }

  if (!document.documentElement.lang) report('html-lang', document.documentElement, 'no lang');
  if (options.topLevel && !document.title.trim()) {
    report('document-title', document.documentElement, 'empty <title>');
  }

  for (const element of elements) {
    // References and attribute values count even for hidden elements.
    for (const attribute of ID_REFS) {
      const value = element.getAttribute(attribute);
      if (value === null) continue;
      const collapsed =
        attribute === 'aria-controls' && element.getAttribute('aria-expanded') === 'false';
      for (const id of value.split(/\s+/).filter(Boolean)) {
        if (!byId(element, id) && !collapsed && !hidden(element)) {
          report('aria-reference', element, `${attribute}="${id}" not in the same tree`);
        }
      }
    }
    if (element.localName === 'label' && element.hasAttribute('for')) {
      const id = element.getAttribute('for')!;
      if (!byId(element, id)) report('label-for', element, `for="${id}" not in the same tree`);
    }
    for (const attribute of element.getAttributeNames()) {
      if (!attribute.startsWith('aria-')) continue;
      if (!ARIA.has(attribute.slice(5))) report('aria-attribute', element, attribute);
      const value = element.getAttribute(attribute);
      if (BOOLEAN_ARIA.includes(attribute) && !['true', 'false', 'undefined'].includes(value!)) {
        report('aria-value', element, `${attribute}="${value}"`);
      }
      if (TRISTATE_ARIA.includes(attribute) && !['true', 'false', 'mixed'].includes(value!)) {
        report('aria-value', element, `${attribute}="${value}"`);
      }
    }
    const explicitRole = element.getAttribute('role');
    if (explicitRole !== null && !ROLES.has(explicitRole.trim().split(/\s+/)[0]!)) {
      report('aria-role', element, `role="${explicitRole}"`);
    }

    if (hidden(element)) continue;
    const role = roleOf(element);

    if (CONTROL_ROLES.has(role) || element.localName === 'iframe') {
      if (!accessibleName(element))
        report('name', element, `${role || element.localName} without a name`);
    }
    if (role === 'dialog' || role === 'alertdialog') {
      if (!accessibleName(element)) report('dialog-name', element, 'dialog without a name');
    }
    if (role === 'img' && !accessibleName(element))
      report('image-name', element, 'image without a name');
    if (element.localName === 'img' && !element.hasAttribute('alt')) {
      report('image-alt', element, '<img> without alt');
    }

    const parents = PARENTS[role];
    if (parents) {
      let parent = parentOf(element);
      while (parent && ['', 'none', 'presentation', 'generic'].includes(roleOf(parent))) {
        parent = parentOf(parent);
      }
      if (!parent || !parents.includes(roleOf(parent))) {
        report('aria-parent', element, `${role} outside ${parents.join('/')}`);
      }
    }

    if (CONTROL_ROLES.has(role) && role !== 'option') {
      for (let parent = parentOf(element); parent; parent = parentOf(parent)) {
        const parentRole = roleOf(parent);
        if (CONTROL_ROLES.has(parentRole) && parentRole !== 'option') {
          report('nested-interactive', element, `${role} inside ${parentRole}`);
          break;
        }
      }
    }

    if (element.localName === 'ul' || element.localName === 'ol') {
      for (const child of element.children) {
        if (!['li', 'script', 'template'].includes(child.localName)) {
          report('list', element, `<${child.localName}> directly in a list`);
          break;
        }
      }
    }

    const ownText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && /\S/.test(node.textContent ?? ''),
    );
    const valueText =
      (element.localName === 'input' &&
        !['checkbox', 'radio', 'range', 'color', 'file', 'hidden'].includes(
          (element as HTMLInputElement).type,
        ) &&
        (element as HTMLInputElement).value !== '') ||
      (element.localName === 'textarea' && (element as HTMLTextAreaElement).value !== '') ||
      element.localName === 'select';
    if (
      (ownText || valueText) &&
      !['option', 'optgroup', 'script', 'style', 'title'].includes(element.localName)
    ) {
      checkContrast(element);
    }
  }
  return violations;
}

/** Info about the focused element, inside shadow roots, for `tabThrough`. */
function focusedInfo(): { inside: boolean; target: string; visible: boolean; indicator: boolean } {
  let element = document.activeElement;
  while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
  if (!element || element === document.body || !document.hasFocus()) {
    return { inside: false, target: '', visible: false, indicator: false };
  }
  if (element.localName === 'iframe') {
    return { inside: false, target: 'iframe', visible: true, indicator: true };
  }
  const shows = (node: Element): boolean => {
    let alpha = 1;
    for (let up: Element | null = node; up;) {
      alpha *= Number(getComputedStyle(up).opacity);
      up =
        up.parentElement ??
        (up.parentNode instanceof ShadowRoot ? (up.parentNode as ShadowRoot).host : null);
    }
    const rect = node.getBoundingClientRect();
    return (
      node.checkVisibility({ visibilityProperty: true }) &&
      alpha > 0.5 &&
      rect.width > 0 &&
      rect.height > 0
    );
  };
  const draws = (node: Element): boolean => {
    const style = getComputedStyle(node);
    const outline = style.outlineStyle !== 'none' && Number.parseFloat(style.outlineWidth) >= 1;
    return outline || style.boxShadow !== 'none';
  };
  let visible = shows(element);
  let indicator = draws(element);
  // A styled file picker: the input is a transparent layer over its label,
  // which shows the focus (`:focus-within`).
  const holder = element.closest('label');
  if ((!visible || !indicator) && holder && shows(holder) && draws(holder)) {
    visible = true;
    indicator = true;
  }
  const label =
    element.getAttribute('aria-label') ||
    element.id ||
    (element.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 30);
  return {
    inside: true,
    target: `${element.localName}${element.id ? `#${element.id}` : ''} "${label}"`,
    visible,
    indicator,
  };
}

const locatorOf = (target: Target) => target.locator(':root');

/** Audits a page or a frame and fails with every violation it finds. */
export async function expectAccessible(
  target: Target,
  label: string,
  ignore: (violation: Violation) => boolean = () => false,
): Promise<void> {
  // Only a page is a whole document; a frame is part of the page around it.
  const topLevel = 'mainFrame' in target;
  const violations = (await locatorOf(target).evaluate(auditDocument, { topLevel })).filter(
    (violation) => !ignore(violation),
  );
  expect(
    violations.map((v) => `${v.rule}: ${v.target} — ${v.detail}`),
    `accessibility of ${label}`,
  ).toEqual([]);
}

/**
 * Presses Tab up to `presses` times; each focused element in `target` must be
 * visible and show a focus indicator. Stops once focus leaves `target`.
 * Returns what was focused, in order.
 */
export async function tabThrough(
  page: Page,
  target: Target,
  presses: number,
  label: string,
): Promise<string[]> {
  const visited: string[] = [];
  const problems: string[] = [];
  for (let press = 0; press < presses; press += 1) {
    await page.keyboard.press('Tab');
    const info = await locatorOf(target).evaluate(focusedInfo);
    if (!info.inside) {
      if (visited.length > 0) break;
      continue;
    }
    visited.push(info.target);
    if (!info.visible) problems.push(`not visible: ${info.target}`);
    if (!info.indicator) problems.push(`no focus indicator: ${info.target}`);
  }
  expect(problems, `focus in ${label} (${visited.length} stops)`).toEqual([]);
  return visited;
}
