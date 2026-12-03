/**
 * The pure half of the HIBP k-anonymity check, after KeePassXC
 * src/networking/HibpDownloader.cpp and src/gui/reports/ReportsWidgetHibp.cpp
 * (Copyright (C) KeePassXC Team, GPL-2.0-or-later or GPL-3.0; this port is
 * part of a GPL-3.0-or-later work).
 *
 * No vault code here: the panel shell imports this module to check prefixes
 * and clean responses without pulling kdbxweb into its bundle.
 */

export const HIBP_RANGE_URL = 'https://api.pwnedpasswords.com/range/';
export const HIBP_PREFIX_LENGTH = 5;
/** Responses are about 100 KiB (2,500 suffixes plus padding); refuse anything far larger. */
export const MAX_RANGE_BYTES = 2 * 1024 * 1024;

const PREFIX = /^[0-9A-F]{5}$/;
const RANGE_LINE = /^([0-9A-F]{35}):(\d{1,12})$/;

/** Exactly five upper-case hex digits: the only part of a hash that leaves the frame. */
export function isHibpPrefix(value: unknown): value is string {
  return typeof value === 'string' && PREFIX.test(value);
}

/**
 * Suffix → count from a range response. Lines that do not look like
 * `SUFFIX:COUNT` are ignored, and so are padding lines (count 0).
 */
export function parseRange(body: string): Map<string, number> {
  const counts = new Map<string, number>();
  if (body.length > MAX_RANGE_BYTES) return counts;
  for (const line of body.split(/\r?\n/)) {
    const match = RANGE_LINE.exec(line.trim().toUpperCase());
    if (!match) continue;
    const count = Number(match[2]);
    if (count > 0 && Number.isSafeInteger(count)) counts.set(match[1]!, count);
  }
  return counts;
}

/** Keeps only well-formed lines; what the shell passes on to the frame. */
export function cleanRange(body: string): string {
  if (body.length > MAX_RANGE_BYTES) return '';
  return body
    .split(/\r?\n/)
    .map((line) => line.trim().toUpperCase())
    .filter((line) => RANGE_LINE.test(line))
    .join('\n');
}

export type ExposureBucket =
  | 'once'
  | 'up_to_10'
  | 'up_to_100'
  | 'up_to_1000'
  | 'up_to_10000'
  | 'up_to_100000'
  | 'up_to_1000000'
  | 'millions';

/** ReportsWidgetHibp::countToText */
export function exposureBucket(count: number): ExposureBucket {
  if (count === 1) return 'once';
  if (count <= 10) return 'up_to_10';
  if (count <= 100) return 'up_to_100';
  if (count <= 1000) return 'up_to_1000';
  if (count <= 10_000) return 'up_to_10000';
  if (count <= 100_000) return 'up_to_100000';
  if (count <= 1_000_000) return 'up_to_1000000';
  return 'millions';
}
