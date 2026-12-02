/**
 * Sets CSS properties through the CSSOM (`element.style.setProperty`).
 *
 * The frame CSP allows styles only with a nonce, so a `style="…"` attribute
 * is refused — and Lit's `styleMap` writes one on its first render. CSSOM
 * changes are not subject to that rule. Use as an element directive:
 * `<span ${cssProps({ width: '40%' })}>`. Property names are CSS names.
 */
import { nothing } from 'lit';
import { Directive, directive, PartType, type ElementPart, type PartInfo } from 'lit/directive.js';

type Props = Record<string, string | undefined>;

class CssPropsDirective extends Directive {
  #previous = new Set<string>();

  constructor(partInfo: PartInfo) {
    super(partInfo);
    if (partInfo.type !== PartType.ELEMENT) throw new Error('cssProps is an element directive');
  }

  render(_props: Props): typeof nothing {
    return nothing;
  }

  override update(part: ElementPart, [props]: [Props]): typeof nothing {
    const style = (part.element as HTMLElement).style;
    for (const name of this.#previous) {
      if (props[name] === undefined || props[name] === '') style.removeProperty(name);
    }
    this.#previous = new Set();
    for (const [name, value] of Object.entries(props)) {
      if (value === undefined || value === '') continue;
      style.setProperty(name, value);
      this.#previous.add(name);
    }
    return nothing;
  }
}

export const cssProps = directive(CssPropsDirective);
