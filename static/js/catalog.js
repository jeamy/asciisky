// The sky catalogues of static/data, loaded once, with J2000 unit vectors.
import { unitVector } from './astro.js';

const url = (name) => new URL(`../data/${name}`, import.meta.url);

async function load(name) {
    const resp = await fetch(url(name));
    if (!resp.ok) throw new Error(`HTTP ${resp.status} for ${name}`);
    return resp.json();
}

const figures = new Map();

/** Constellations of one culture; ``figures/index.json`` lists the cultures. */
export function loadFigures(culture) {
    if (!figures.has(culture)) {
        const request = load(`figures/${culture}.json`);
        request.catch(() => figures.delete(culture));
        figures.set(culture, request);
    }
    return figures.get(culture);
}

export async function loadCatalog() {
    const [stars, deepsky, milkyway, cultures, western] = await Promise.all([
        load('stars.json'), load('deepsky.json'), load('milkyway.json'), load('figures/index.json'), loadFigures('western'),
    ]);
    const byHip = new Map();
    const list = stars.stars.map(([hip, ra, dec, magnitude]) => {
        const star = {
            hip, ra, dec, magnitude, v: unitVector(ra, dec),
            name: stars.names[hip] || null, designation: stars.designations[hip] || null,
        };
        byHip.set(hip, star);
        return star;
    });
    for (const o of deepsky) {
        o.v = unitVector(o.ra, o.dec);
        o.messier = /^M\d/.test(o.id);
    }
    return { stars: list, byHip, deepsky, milkyway, cultures, western, constellations: new Map(western.map((c) => [c.id, c])) };
}

/** Level 0..5 of the Milky Way at a J2000 position. */
export function milkyWayLevel(mw, ra, dec) {
    const row = Math.min(mw.rows - 1, Math.max(0, Math.floor((90 - dec) / mw.step)));
    const col = Math.floor(ra / mw.step) % mw.cols;
    return mw.levels.charCodeAt(row * mw.cols + col) - 48;
}
