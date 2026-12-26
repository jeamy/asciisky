// Altitude of one object over the night, as a small SVG.
import { svgEl } from '../ui/dom.js';
import { t } from '../i18n.js';
import { fmtClock, hourOf } from '../ui/format.js';

const W = 260;
const H = 96;
const TOP = 6;
const BOTTOM = 80;

/** @param {object} o  { night, altitudeAt(ms), now, timeZone } */
export function altitudeCurve({ night, altitudeAt, now, timeZone }) {
    // The dark half of the day: two hours around sunset and sunrise, else noon to noon.
    const from = night.twilight.sunset ? Math.max(night.start, night.twilight.sunset - 7200000) : night.start;
    const to = night.twilight.sunrise ? Math.min(night.end, night.twilight.sunrise + 7200000) : night.end;
    const x = (time) => ((time - from) / (to - from)) * W;
    const y = (altitude) => BOTTOM - (Math.max(-10, altitude) / 90) * (BOTTOM - TOP);
    const parts = [svgEl('rect', { x: 0, y: 0, width: W, height: H, class: 'curve-bg' })];
    for (const kind of ['sunset|sunrise', 'civil_dusk|civil_dawn', 'nautical_dusk|nautical_dawn', 'astronomical_dusk|astronomical_dawn']) {
        const [a, b] = kind.split('|').map((k) => night.twilight[k]);
        if (a && b) parts.push(svgEl('rect', { x: x(a), y: TOP - 6, width: Math.max(0, x(b) - x(a)), height: BOTTOM, class: 'curve-dark' }));
    }
    for (const alt of [30, 60]) parts.push(svgEl('line', { x1: 0, x2: W, y1: y(alt), y2: y(alt), class: 'curve-grid' }), svgEl('text', { x: 2, y: y(alt) - 2, class: 'curve-text' }, `${alt}°`));
    parts.push(svgEl('line', { x1: 0, x2: W, y1: y(0), y2: y(0), class: 'curve-horizon' }));
    const hour = 3600000;
    for (let time = Math.ceil(from / hour) * hour; time < to; time += hour) {
        const h = hourOf(time, timeZone);
        if (h % 3) continue;
        parts.push(svgEl('line', { x1: x(time), x2: x(time), y1: BOTTOM, y2: BOTTOM + 3, class: 'curve-horizon' }),
            svgEl('text', { x: x(time), y: H - 3, class: 'curve-text', 'text-anchor': 'middle' }, String(h)));
    }
    const points = [];
    for (let time = from; time <= to; time += 600000) {
        const altitude = altitudeAt(time);
        if (altitude != null) points.push(`${x(time).toFixed(1)},${y(altitude).toFixed(1)}`);
    }
    parts.push(svgEl('polyline', { points: points.join(' '), class: 'curve-line' }));
    if (now >= from && now <= to) parts.push(svgEl('line', { x1: x(now), x2: x(now), y1: 0, y2: BOTTOM, class: 'curve-now' }));
    return svgEl('svg', {
        viewBox: `0 0 ${W} ${H}`, class: 'altitude-curve', role: 'img',
        'aria-label': `${t('altitude_curve')} ${fmtClock(new Date(from).toISOString(), timeZone)} – ${fmtClock(new Date(to).toISOString(), timeZone)}`,
    }, parts);
}
