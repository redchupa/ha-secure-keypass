/**
 * Saves a file from inside the frame (`allow-downloads`, spike S2). Used for
 * encrypted vault copies only; nothing is handed to the shell.
 */
export function saveFile(name: string, data: ArrayBuffer, type = 'application/octet-stream'): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = name;
  anchor.rel = 'noopener';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
