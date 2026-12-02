/**
 * "Choose custom login fields" (KeePassXC-Browser content/custom-fields-banner.js):
 * the user clicks the username, password, one-time-code and other fields of
 * a page whose form the detection gets wrong. Selectors are saved per page
 * by the service worker (key from `sender`, I4); nothing here sees a value.
 */
import type { CustomFields } from '../shared/site-rules';
import { collectInputs, cssPath, isVisible, OWN_ATTRIBUTE, typeOf } from './fields';

export interface ChooserLabels {
  username: string;
  password: string;
  totp: string;
  fields: string;
  skip: string;
  save: string;
  clear: string;
  cancel: string;
}

type Step = 'username' | 'password' | 'totp' | 'fields';
const STEPS: Step[] = ['username', 'password', 'totp', 'fields'];
const Z = '2147483647';

/**
 * Shows the chooser; resolves with the chosen fields, `null` to remove the
 * page's custom fields, or `undefined` when cancelled.
 */
export function chooseFields(labels: ChooserLabels): Promise<CustomFields | null | undefined> {
  return new Promise((resolve) => {
    const host = document.createElement('haskp-ui');
    host.setAttribute(OWN_ATTRIBUTE, '');
    host.setAttribute(
      'style',
      `all: initial !important; position: fixed !important; inset: 0 !important; z-index: ${Z} !important;`,
    );
    const root = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = `
      .box { position: fixed; box-sizing: border-box; border: 2px dashed #03a9f4;
        background: rgba(3,169,244,0.12); cursor: pointer; border-radius: 4px; }
      .box:hover { background: rgba(3,169,244,0.3); }
      .box[data-role] { border-style: solid; background: rgba(76,175,80,0.25); border-color: #4caf50; }
      .box[data-role]::after { content: attr(data-label); position: absolute; top: -18px; left: 0;
        font: 12px system-ui, sans-serif; color: #fff; background: #4caf50; padding: 1px 4px; border-radius: 3px; }
      .panel { position: fixed; top: 8px; left: 50%; transform: translateX(-50%); display: flex;
        gap: 8px; align-items: center; padding: 8px 12px; border-radius: 8px; background: #263238;
        color: #fff; font: 14px system-ui, sans-serif; box-shadow: 0 2px 12px rgba(0,0,0,.3); }
      button { font: inherit; border: 0; border-radius: 6px; padding: 4px 10px; cursor: pointer;
        background: #455a64; color: #fff; }
      button.primary { background: #03a9f4; }
    `;
    const panel = document.createElement('div');
    panel.className = 'panel';
    const prompt = document.createElement('span');
    const skip = document.createElement('button');
    skip.textContent = labels.skip;
    const save = document.createElement('button');
    save.className = 'primary';
    save.textContent = labels.save;
    const clear = document.createElement('button');
    clear.textContent = labels.clear;
    const cancel = document.createElement('button');
    cancel.textContent = labels.cancel;
    panel.append(prompt, skip, save, clear, cancel);
    root.append(style, panel);

    let step = 0;
    const chosen: Record<Step, HTMLInputElement[]> = {
      username: [],
      password: [],
      totp: [],
      fields: [],
    };
    const candidates = collectInputs().filter(
      (input) =>
        ['text', 'email', 'password', 'tel', 'number', 'username', ''].includes(typeOf(input)) &&
        isVisible(input),
    );
    const boxes = candidates.map((input) => {
      const box = document.createElement('div');
      box.className = 'box';
      box.addEventListener('click', (event) => {
        if (!event.isTrusted) return;
        const current = STEPS[step]!;
        for (const key of STEPS) chosen[key] = chosen[key].filter((item) => item !== input);
        if (current === 'fields') chosen.fields.push(input);
        else chosen[current] = [input];
        render();
        if (current !== 'fields') next();
      });
      root.append(box);
      return { input, box };
    });

    const place = () => {
      for (const { input, box } of boxes) {
        const rect = input.getBoundingClientRect();
        box.style.left = `${rect.left - 2}px`;
        box.style.top = `${rect.top - 2}px`;
        box.style.width = `${rect.width + 4}px`;
        box.style.height = `${rect.height + 4}px`;
      }
    };
    const render = () => {
      const current = STEPS[step]!;
      prompt.textContent = labels[current];
      for (const { input, box } of boxes) {
        const role = STEPS.find((key) => chosen[key].includes(input));
        if (role) {
          box.dataset.role = role;
          box.dataset.label = labels[role];
        } else {
          delete box.dataset.role;
          delete box.dataset.label;
        }
      }
    };
    const next = () => {
      if (step < STEPS.length - 1) step++;
      render();
    };
    const finish = (result: CustomFields | null | undefined) => {
      removeEventListener('scroll', place, true);
      removeEventListener('resize', place);
      removeEventListener('keydown', onKey, true);
      host.remove();
      resolve(result);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.isTrusted && event.key === 'Escape') finish(undefined);
    };

    skip.addEventListener('click', (event) => event.isTrusted && next());
    cancel.addEventListener('click', (event) => event.isTrusted && finish(undefined));
    clear.addEventListener('click', (event) => event.isTrusted && finish(null));
    save.addEventListener('click', (event) => {
      if (!event.isTrusted) return;
      const one = (key: Step) => (chosen[key][0] ? cssPath(chosen[key][0]) : null);
      finish({
        username: one('username'),
        password: one('password'),
        totp: one('totp'),
        fields: chosen.fields.slice(0, 10).map(cssPath),
      });
    });
    addEventListener('scroll', place, true);
    addEventListener('resize', place);
    addEventListener('keydown', onKey, true);
    document.documentElement.append(host);
    place();
    render();
  });
}
