/**
 * Copy and clear the clipboard from the offscreen document (reason
 * CLIPBOARD), so a copied password never passes through the popup and the
 * clear still happens after the popup has closed (PARITY I: 10 s default).
 *
 * Without the clipboardRead permission the extension cannot check what the
 * clipboard holds later; the clear overwrites it unconditionally.
 */
export interface ClipboardLike {
  copy(text: string, clearAfterSeconds: number): boolean | Promise<boolean>;
}

/** Chrome's offscreen document: a copy command whose event carries the text. */
function writeWithCommand(value: string): boolean {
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

/**
 * Firefox (M10): the engine's frame in the background page writes with the
 * Clipboard API, which the clipboardWrite permission allows there. A copy
 * command in that frame reports success and copies nothing.
 */
async function writeWithApi(value: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(value);
    return true;
  } catch {
    return false;
  }
}

function write(value: string): boolean | Promise<boolean> {
  return __HASKP_FIREFOX__ ? writeWithApi(value) : writeWithCommand(value);
}

export class OffscreenClipboard implements ClipboardLike {
  #timer: ReturnType<typeof setTimeout> | undefined;

  async copy(text: string, clearAfterSeconds: number): Promise<boolean> {
    const ok = await write(text);
    // A newer copy replaces the clipboard, and with it the earlier clear.
    clearTimeout(this.#timer);
    this.#timer =
      ok && clearAfterSeconds > 0
        ? setTimeout(() => void write(''), clearAfterSeconds * 1000)
        : undefined;
    return ok;
  }
}
