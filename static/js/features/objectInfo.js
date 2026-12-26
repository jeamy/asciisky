// What the detail panel says about a body, star, deep-sky object or radiant.
import { t } from '../i18n.js';
import { listSymbol } from '../skyGrid.js';
import { DSO_GLYPHS, dsoTitle, lang, starTitle } from '../skyLayers.js';
import { SkyTransform, jupiterMoons, riseTransitSet } from '../astro.js';
import { nextPeak } from '../showers.js';
import { el } from '../ui/dom.js';
import { displayName, fmtClock, fmtDate, fmtDegrees, fmtNumber } from '../ui/format.js';
import { altitudeCurve } from './curve.js';
import { bestTime, bodyAt, darkSpan } from './night.js';

const iso = (time) => new Date(time).toISOString();

export function hitTitle(hit) {
    const { kind, obj } = hit;
    if (kind === 'dso') return dsoTitle(obj);
    if (kind === 'star') return starTitle(obj);
    if (kind === 'radiant') return obj[lang()];
    return displayName(obj.name);
}

export function hitSymbol(hit) {
    if (hit.kind === 'dso') return DSO_GLYPHS[hit.obj.type] || '%';
    if (hit.kind === 'star') return '✦';
    if (hit.kind === 'radiant') return '✺';
    return listSymbol(hit.obj);
}

export const hitKey = (hit) => `${hit.kind}:${hit.kind === 'star' ? hit.obj.hip : hit.kind === 'body' ? hit.obj.name : hit.obj.id}`;

/** Altitude of the object at a time: fixed ones exactly, bodies from their track or fixed for the night. */
export function altitudeFunction(hit, { sky, location, night }) {
    const { obj } = hit;
    if (hit.kind === 'body' && night?.bodies[obj.name]) return (time) => bodyAt(night, obj.name, time)?.altitude ?? null;
    const at = hit.kind === 'body' ? sky.toRaDec(obj.altitude, obj.azimuth) : obj;
    return (time) => new SkyTransform(time, location.latitude, location.longitude).toAltAz(at.ra, at.dec).altitude;
}

/** Jupiter's bright moons as a line of text, east on the left as seen from the north. */
export function moonsLine(time) {
    const half = 22; // characters each side, for Kallisto's 26.4 Jupiter radii
    const cells = Array(2 * half + 1).fill(' ');
    cells[half - 1] = '(';
    cells[half] = '♃';
    cells[half + 1] = ')';
    for (const moon of jupiterMoons(time)) {
        if (moon.behind && Math.hypot(moon.x, moon.y) < 1) continue; // hidden by the planet
        const x = moon.x * (half / 26.5);
        // Beside the planet at least when it is not in front of it.
        const cell = Math.abs(moon.x) < 1 ? 0 : Math.sign(x) * Math.max(2, Math.round(Math.abs(x)));
        cells[half + cell] = moon.name[0];
    }
    return cells.join('');
}

/**
 * @param {object} hit  { kind, obj }
 * @param {object} ctx  { sky, location, timeZone, night, catalog, onTime(ms) }
 */
export function describe(hit, ctx) {
    const { kind, obj } = hit;
    const { sky, timeZone, night, catalog } = ctx;
    const pos = kind === 'body' ? obj : sky.toAltAz(obj.ra, obj.dec);
    const rows = [[t('altitude'), fmtDegrees(pos.altitude)], [t('azimuth'), fmtDegrees(pos.azimuth)]];
    const constellation = (id) => catalog?.constellations.get(id)?.[lang()];
    if (kind === 'body') {
        if (Number.isFinite(obj.distance)) rows.push([t('distance'), `${fmtNumber(obj.distance, 3)} ${t('au')}`]);
        if (obj.rise_time) rows.push([t('rise_time'), fmtClock(obj.rise_time, timeZone)]);
        if (obj.transit_time) rows.push([t('transit_time'), fmtClock(obj.transit_time, timeZone)]);
        if (obj.set_time) rows.push([t('set_time'), fmtClock(obj.set_time, timeZone)]);
        if (typeof obj.phase === 'number') {
            rows.push([t('phase'), `${fmtNumber(obj.phase * 100)} %${obj.phase_name ? ` · ${t(obj.phase_name)}` : ''}`]);
        }
        if (Number.isFinite(obj.magnitude)) rows.push([t('magnitude'), fmtNumber(obj.magnitude)]);
    } else {
        const r = riseTransitSet(obj.ra, obj.dec, sky.time, sky.latitude, sky.longitude);
        if (r.always) rows.push([t('rise_time'), t('always_up')]);
        else if (r.never) rows.push([t('rise_time'), t('never_up')]);
        else rows.push([t('rise_time'), fmtClock(iso(r.rise), timeZone)]);
        if (!r.never) rows.push([t('transit_time'), `${fmtClock(iso(r.transit), timeZone)} · ${fmtDegrees(r.maxAltitude, 0)}`]);
        if (r.set) rows.push([t('set_time'), fmtClock(iso(r.set), timeZone)]);
        const magnitude = kind === 'dso' ? obj.mag : obj.magnitude;
        if (Number.isFinite(magnitude)) rows.push([t('magnitude'), fmtNumber(magnitude)]);
        if (kind === 'dso') {
            rows.push([t('object_type'), t(`dso_${obj.type}`)]);
            if (obj.size) rows.push([t('apparent_size'), `${fmtNumber(obj.size, obj.size < 10 ? 1 : 0)}′`]);
            if (constellation(obj.con)) rows.push([t('constellation'), constellation(obj.con)]);
            if (obj.cat) rows.push([t('catalogue'), obj.cat]);
        }
        if (kind === 'star') {
            if (obj.name && obj.designation) rows.push([t('designation'), obj.designation]);
            const con = obj.designation && constellation(obj.designation.split(' ').at(-1));
            if (con) rows.push([t('constellation'), con]);
            rows.push([t('catalogue'), `HIP ${obj.hip}`]);
        }
        if (kind === 'radiant') {
            rows.push([t('shower_peak'), fmtDate(nextPeak(obj, new Date(sky.time)), 'UTC')], [t('shower_rate'), `~${obj.zhr}`]);
        }
    }
    if (!(pos.altitude > 0)) rows.push(['', t('below_horizon')]);

    const nodes = [];
    if (night) {
        const altitudeAt = altitudeFunction(hit, ctx);
        nodes.push(altitudeCurve({ night, altitudeAt, now: sky.time, timeZone }));
        const dark = darkSpan(night);
        const best = dark && obj.name !== 'sun' && bestTime(altitudeAt, dark.from, dark.to);
        if (best && best.altitude > 5) {
            nodes.push(el('button', { type: 'button', class: 'btn btn-small detail-best', onclick: () => ctx.onTime(best.time) },
                `${t('best_time')} ${fmtClock(iso(best.time), timeZone)} · ${fmtDegrees(best.altitude, 0)}`));
        }
    }
    if (kind === 'body' && obj.name === 'jupiter') {
        nodes.push(el('figure', { class: 'moons' },
            el('pre', {}, moonsLine(sky.time)),
            el('figcaption', {}, t('jupiter_moons_caption'))));
    }
    return { symbol: hitSymbol(hit), title: hitTitle(hit), rows, nodes };
}
