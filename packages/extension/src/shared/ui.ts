/** Tiny DOM helpers for the spike pages. Text is always set with textContent (I9). */

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  text?: string,
  attrs: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value);
  return node;
}

export function output(): { node: HTMLPreElement; show: (value: unknown) => void } {
  const node = el('pre', '', { id: 'output', 'aria-live': 'polite' });
  return {
    node,
    show(value: unknown) {
      node.textContent = typeof value === 'string' ? value : JSON.stringify(value, null, 2);
    },
  };
}

export function action(label: string, run: () => Promise<unknown>, show: (v: unknown) => void) {
  const button = el('button', label, { type: 'button' });
  button.addEventListener('click', () => {
    run().then(show, (error: unknown) =>
      show(`Error: ${error instanceof Error ? error.message : String(error)}`),
    );
  });
  return button;
}
