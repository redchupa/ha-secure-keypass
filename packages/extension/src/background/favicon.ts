/**
 * The tab's icon for a newly saved login (KeePassXC-Browser
 * downloadFaviconAfterSave, off by default). Only the icon the browser shows
 * for the tab: a `data:` URL or an http(s) URL of the page's own origin,
 * fetched without cookies, at most 256 KiB, redrawn as a 32×32 PNG.
 */
import { originOf } from '@haskp/core/urlmatch/origin';
import { bytesToBase64 } from '../shared/messages';

const MAX_BYTES = 256 * 1024;
const SIZE = 32;

export async function faviconPng(tabId: number): Promise<string | undefined> {
  const tab = await chrome.tabs.get(tabId);
  const icon = tab.favIconUrl;
  if (!icon) return undefined;
  const pageOrigin = originOf(tab.url ?? '');
  if (!icon.startsWith('data:image/') && (!pageOrigin || originOf(icon) !== pageOrigin)) {
    return undefined;
  }
  const response = await fetch(icon, { credentials: 'omit', cache: 'force-cache' });
  if (!response.ok) return undefined;
  const blob = await response.blob();
  if (blob.size === 0 || blob.size > MAX_BYTES || !blob.type.startsWith('image/')) return undefined;
  const bitmap = await createImageBitmap(blob, {
    resizeWidth: SIZE,
    resizeHeight: SIZE,
    resizeQuality: 'high',
  });
  const canvas = new OffscreenCanvas(SIZE, SIZE);
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, SIZE, SIZE);
  bitmap.close();
  const png = await canvas.convertToBlob({ type: 'image/png' });
  return bytesToBase64(await png.arrayBuffer());
}
