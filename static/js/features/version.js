// Tells when the server has a newer version than this page.
import { API_ENDPOINTS, CONFIG } from '../constants.js';

/** Version in an address like /assets/<version>/js/..., null when served without one. */
export const versionOf = (url) => /\/assets\/([0-9a-f]+)\//.exec(url)?.[1] ?? null;

const own = versionOf(import.meta.url);
let last = Date.now();

/** Ask at most every ten minutes; true when a reload would bring something new. */
export async function newVersionAvailable() {
    if (!own || Date.now() - last < CONFIG.VERSION_CHECK_MS) return false;
    last = Date.now();
    try {
        const resp = await fetch(API_ENDPOINTS.VERSION, { cache: 'no-store' });
        const version = resp.ok ? (await resp.json()).version : null;
        return !!version && version !== own;
    } catch (_) {
        return false; // offline or restarting: ask again later
    }
}
