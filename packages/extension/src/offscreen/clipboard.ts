/**
 * Copy and clear the clipboard from the offscreen document (reason
 * CLIPBOARD), so a copied password never passes through the popup and the
 * clear still happens after the popup has closed (PARITY I: 10 s default).
 *
 * Without the clipboardRead permission the extension cannot check what the
 * clipboard holds later; the clear overwrites it unconditionally.
 */
export interface ClipboardLike {
  copy(text: string, clearAfterSeconds: number): boolean;
}

function write(value: string): boolean {
  const onCopy = (event: ClipboardEvent): void => {
    event.clipboardData?.setData('text/plain', value);
    event.preventDefault();
  };
  document.addEventListener('copy', onCopy);
  try {
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    document.removeEventListener('copy', onCopy);
  }
}

export class OffscreenClipboard implements ClipboardLike {
  #timer: ReturnType<typeof setTimeout> | undefined;

  copy(text: string, clearAfterSeconds: number): boolean {
    clearTimeout(this.#timer);
    const ok = write(text);
    if (ok && clearAfterSeconds > 0) {
      this.#timer = setTimeout(() => write(''), clearAfterSeconds * 1000);
    }
    return ok;
  }
}
