import 'server-only';
import { getPropertyBySlug } from '@/data/properties';
import type { Property } from '@/data/types';

/**
 * The Wi-Fi sign-up page in each home: /wifi/<key>, the link in the QR code
 * printed for that home. The key is the only thing that keeps a stranger
 * from opening a home's page and reading its Wi-Fi password, so it is long,
 * random and NOT in this repository (which is public). It comes from the
 * Vercel environment variable:
 *
 *   WIFI_PAGE_KEYS = "minsi-pond:k3y...,clover-lodge:k3y...,…"
 *
 * one slug:key pair per home, comma-separated. A home without a key has no
 * page. To retire a printed card, change that home's key and print a new QR.
 */

/** Letters, digits, - and _; long enough not to be guessed. */
const KEY_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

/**
 * slug → key, from WIFI_PAGE_KEYS; listed homes only, malformed pairs ignored.
 * Forgiving about how the value was pasted: pairs may be separated by commas,
 * spaces or new lines, and stray quotes or a leading "WIFI_PAGE_KEYS=" are
 * ignored.
 */
export function wifiPageKeys(): Map<string, string> {
  const keys = new Map<string, string>();
  const raw = (process.env.WIFI_PAGE_KEYS ?? '').replace(/^\s*WIFI_PAGE_KEYS\s*[=:]\s*/i, '').replace(/["'`]/g, '').replace(/\s*:\s*/g, ':');
  for (const pair of raw.split(/[\s,;]+/)) {
    const [slug, key] = pair.split(':').map((s) => s.trim());
    if (slug && key && KEY_PATTERN.test(key) && getPropertyBySlug(slug)) keys.set(slug, key);
  }
  return keys;
}

/** The home a Wi-Fi page key belongs to, or null for an unknown key. */
export function wifiPageProperty(key: string): Property | null {
  if (!KEY_PATTERN.test(key)) return null;
  for (const [slug, k] of wifiPageKeys()) if (k === key) return getPropertyBySlug(slug) ?? null;
  return null;
}
