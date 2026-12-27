// The fixed sky, drawn as characters on a canvas behind the text grid: Milky
// Way, guide lines, constellations, deep sky, stars, radiants, a satellite's
// track.  Positions are exact, not rounded to cells; colours are the theme's
// tokens.
import { eclipticPoint, unitVector } from './astro.js';
import { milkyWayLevel } from './catalog.js';
import { t, getCurrentLanguage } from './i18n.js';
import { activeShowers } from './showers.js';

// Faintest star and deep-sky magnitude, and faintest named star, by field of view.
const LIMITS = [
    { fov: 360, star: 3.6, dso: 6, name: 0.9 },
    { fov: 180, star: 4.3, dso: 7.5, name: 1.7 },
    { fov: 120, star: 4.9, dso: 8.5, name: 2.3 },
    { fov: 90, star: 5.4, dso: 9.2, name: 3 },
    { fov: 60, star: 6, dso: 10, name: 4 },
    { fov: 0, star: 8, dso: 99, name: 8 },
];

export const DSO_GLYPHS = {
    galaxy: '@', open_cluster: '%', globular_cluster: '#', cluster_nebula: '&', nebula: '&',
    supernova_remnant: '&', planetary_nebula: 'o', double_star: ':', star_cloud: '%',
};
// The legend on the map: one short word per sign, in this order.
export const LEGEND = [
    ['@', 'legend_galaxy'], ['%', 'legend_open'], ['#', 'legend_globular'], ['&', 'legend_nebula'], ['o', 'legend_planetary'], [':', 'legend_double'],
];
const MILKY_WAY = [null, ['░', 0.26], ['░', 0.42], ['▒', 0.38], ['▒', 0.52], ['▓', 0.5]];
const RADIANT = '✺';

export const lang = () => (getCurrentLanguage() === 'en' ? 'en' : 'de');
export const dsoTitle = (o) => [o.id, o[lang()]].filter(Boolean).join(' · ');
export const starTitle = (s) => s.name || s.designation || `HIP ${s.hip}`;

export function limitsFor(view) {
    const fov = view.mode === 'planisphere' ? 200 / view.zoom : view.fov;
    return LIMITS.find((l) => fov >= l.fov);
}

/** Factor that keeps the size of signs and names while the planisphere is zoomed. */
export const unzoom = (view) => (view.mode === 'planisphere' ? 1 / view.zoom : 1);

const pole = (sign) => ({ ra: 0, dec: 90 * sign });
const circle = (point) => Array.from({ length: 121 }, (_, i) => {
    const p = point(i * 3);
    return unitVector(p.ra, p.dec);
});
let guides = null;

export class SkyLayers {
    constructor(canvas) {
        this.canvas = canvas;
        this.ctx = canvas.getContext('2d');
    }

    /**
     * @param {object} s  { geo, m, view, sky (SkyTransform), catalog, figures, layers, track, marked, font, reserved }
     * @returns {{placed: object[], figureLabels: object[]}}  what can be tapped, and the constellations' names
     */
    draw(s) {
        const { m, view } = s;
        const { ctx, canvas } = this;
        // A zoomed planisphere is scaled by CSS: draw it as fine as it shows.
        const scale = Math.min(4, (window.devicePixelRatio || 1) * (view.mode === 'planisphere' ? view.zoom : 1));
        const [w, h] = [Math.max(1, Math.round(m.width * scale)), Math.max(1, Math.round(m.height * scale))];
        if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
        }
        ctx.setTransform(scale, 0, 0, scale, 0, 0);
        ctx.clearRect(0, 0, m.width, m.height);
        const css = getComputedStyle(canvas);
        const token = (name) => css.getPropertyValue(name).trim();
        this.colors = {
            fg: token('--fg'), dim: token('--fg-dim'), accent: token('--accent'), bg: token('--bg'), line: token('--overlay-constellation'),
        };
        this.mono = css.fontFamily;
        this.labelPx = parseFloat(token('--text-map')) || 10;
        this.figurePx = parseFloat(token('--text-figure')) || 11;
        this.s = s;
        this.boxes = [...(s.reserved || [])]; // [left, top, right, bottom] taken by labels
        this.placed = [];
        this.limits = limitsFor(view);
        // CSS magnifies the zoomed planisphere: draw signs, names and lines
        // smaller by that much, so only the distances grow.
        this.k = unzoom(view);
        // The planisphere shows the whole sky in a small circle: finer stars.
        this.starSize = view.mode === 'planisphere' ? 0.62 + 0.08 * (view.zoom - 1) : 1;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        if (!s.sky || !s.catalog) return { placed: [], figureLabels: [] };

        const on = s.layers;
        if (on.milkyway) this._milkyWay();
        if (on.guides) this._guides();
        const figureLabels = on.constellations ? this._figures() : [];
        if (on.messier || on.deepsky) this._deepSky();
        if (on.stars) this._stars();
        if (on.radiants) this._radiants();
        if (s.track) this._track();
        if (s.marked) this._marker();
        ctx.globalAlpha = 1;
        return { placed: this.placed, figureLabels };
    }

    _project(v) {
        const d = this.s.sky.vectorToAltAz(v[0], v[1], v[2]);
        return this._place(d.altitude, d.azimuth);
    }

    _place(altitude, azimuth) {
        const p = this.s.geo.projectExact(altitude, azimuth);
        const { cw, ch } = this.s.m;
        return { x: (p.col + 0.5) * cw, y: (p.row + 0.5) * ch, row: p.row, col: p.col, inside: p.inside, altitude, azimuth };
    }

    _glyph(char, x, y, px, color, alpha) {
        const { ctx } = this;
        ctx.font = `${px * this.k}px ${this.mono}`;
        ctx.fillStyle = color;
        ctx.globalAlpha = alpha;
        ctx.fillText(char, x, y);
    }

    /** A label beside a point unless it would cover another one. */
    _label(text, x, y, { color = this.colors.dim, alpha = 0.9, force = false, px = this.labelPx } = {}) {
        const { ctx, k } = this;
        px *= k;
        ctx.font = `${px}px ${this.mono}`;
        const w = ctx.measureText(text).width;
        let left = x + 6 * k;
        if (left + w > this.s.m.width) left = x - 6 * k - w;
        const box = [left - 2, y - px * 0.7, left + w + 2, y + px * 0.7];
        if (!force && this.boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) return false;
        this.boxes.push(box);
        ctx.textAlign = 'left';
        ctx.globalAlpha = alpha;
        ctx.lineWidth = 3 * k;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = this.colors.bg;
        ctx.strokeText(text, left, y);
        ctx.fillStyle = color;
        ctx.fillText(text, left, y);
        ctx.textAlign = 'center';
        return true;
    }

    _milkyWay() {
        const { geo, m, sky, catalog, font } = this.s;
        const { ctx } = this;
        ctx.font = `${font}px ${this.mono}`;
        ctx.fillStyle = this.colors.dim;
        ctx.textAlign = 'left';
        for (let row = 0; row < geo.rows; row++) {
            // Neighbours alike go in one call, in short runs so that a font with
            // other widths cannot drift off the cells.
            let run = null;
            const flush = () => {
                if (!run) return;
                ctx.globalAlpha = run.alpha;
                ctx.fillText(run.char.repeat(run.length), run.col * m.cw, (row + 0.5) * m.ch);
                run = null;
            };
            for (let col = 0; col < geo.cols; col++) {
                const d = geo.unproject(row, col);
                const p = d && sky.toRaDec(d.altitude, d.azimuth);
                const style = p && MILKY_WAY[milkyWayLevel(catalog.milkyway, p.ra, p.dec)];
                if (!style) {
                    flush();
                    continue;
                }
                const alpha = style[1] * (d.altitude < 0 ? 0.35 : 1);
                if (run && run.char === style[0] && run.alpha === alpha && run.length < 6) {
                    run.length++;
                    continue;
                }
                flush();
                run = { char: style[0], alpha, col, length: 1 };
            }
            flush();
        }
        ctx.textAlign = 'center';
    }

    /** A line through points, broken where it leaves the view or wraps around. */
    _polyline(points) {
        const { ctx } = this;
        const { geo, m } = this.s;
        const span = geo.mode === 'horizon' ? ((geo.cols - 2) * m.cw * 360) / geo.fovDeg : Infinity;
        ctx.beginPath();
        let last = null;
        for (const p of points) {
            const jump = last && Math.abs(p.x - last.x) > span / 2;
            if (last && !jump && (p.inside || last.inside)) {
                ctx.moveTo(last.x, last.y);
                ctx.lineTo(p.x, p.y);
            }
            last = p;
        }
        ctx.stroke();
    }

    _guides() {
        guides ||= {
            ecliptic: circle(eclipticPoint),
            celestial_equator: circle((ra) => ({ ra, dec: 0 })),
            poles: [['celestial_pole_n', pole(1)], ['celestial_pole_s', pole(-1)]].map(([key, p]) => [key, unitVector(p.ra, p.dec)]),
        };
        const { ctx } = this;
        for (const [key, dash] of [['ecliptic', [6, 4]], ['celestial_equator', [2, 4]]]) {
            const points = guides[key].map((v) => this._project(v));
            ctx.globalAlpha = 0.6;
            ctx.strokeStyle = this.colors.accent;
            ctx.lineWidth = this.k;
            ctx.setLineDash(dash.map((d) => d * this.k));
            this._polyline(points);
            ctx.setLineDash([]);
            const shown = points.filter((p) => p.inside && p.altitude > 5);
            if (shown.length) {
                const at = shown[Math.floor(shown.length / 3)];
                this._label(t(key), at.x, at.y - 8 * this.k, { color: this.colors.accent });
            }
        }
        for (const [key, v] of guides.poles) {
            const p = this._project(v);
            if (!p.inside || p.altitude < 0) continue;
            this._glyph('+', p.x, p.y, 16, this.colors.accent, 0.9);
            this._label(t(key), p.x, p.y, { color: this.colors.accent });
        }
    }

    _figures() {
        const { ctx } = this;
        const { geo, m, catalog, layers } = this.s;
        const labels = [];
        const span = (geo.cols - 2) * m.cw;
        const maxRank = this.limits.fov >= 360 ? 1 : this.limits.fov >= 180 ? 2 : 3;
        ctx.strokeStyle = this.colors.line;
        for (const figure of this.s.figures || []) {
            const points = new Map();
            const place = (hip) => {
                if (!points.has(hip)) {
                    const star = catalog.byHip.get(hip);
                    points.set(hip, star ? this._project(star.v) : null);
                }
                return points.get(hip);
            };
            for (const [a, b] of figure.lines) {
                const [p, q] = [place(a), place(b)];
                if (!p || !q) continue;
                const below = p.altitude < 0 || q.altitude < 0;
                ctx.globalAlpha = below ? 0.25 : 0.7;
                ctx.lineWidth = this.k;
                ctx.setLineDash(below ? [3 * this.k, 3 * this.k] : []);
                if (geo.mode === 'horizon' && geo.fovDeg >= 360 && Math.abs(q.x - p.x) > span / 2) {
                    // Across the seam: once leaving each edge.
                    const shift = q.x > p.x ? -span : span;
                    this._segment(p.x, p.y, q.x + shift, q.y);
                    this._segment(p.x - shift, p.y, q.x, q.y);
                } else {
                    this._polyline([p, q]);
                }
            }
            for (const hip of figure.stars || []) place(hip);
            ctx.setLineDash([]);
            const shown = [...points.values()].filter((p) => p?.inside);
            if (!layers.stars || figure.stars) {
                ctx.fillStyle = this.colors.line;
                for (const p of shown) {
                    ctx.globalAlpha = p.altitude < 0 ? 0.4 : 1;
                    ctx.beginPath();
                    ctx.arc(p.x, p.y, 1.6 * this.k * (this.starSize < 1 ? 0.8 : 1), 0, 2 * Math.PI);
                    ctx.fill();
                }
            }
            if (!shown.length || figure.rank > maxRank || shown.length < points.size / 3) continue;
            let xs = shown.map((p) => p.x);
            if (geo.mode === 'horizon' && geo.fovDeg >= 360 && Math.max(...xs) - Math.min(...xs) > span / 2) {
                xs = xs.map((x) => (x < m.width / 2 ? x + span : x));
            }
            let x = xs.reduce((sum, v) => sum + v, 0) / xs.length;
            if (x > m.width) x -= span;
            const y = shown.reduce((sum, p) => sum + p.y, 0) / shown.length;
            const text = figure[lang()];
            const half = (text.length * 0.31 * this.figurePx + 2) * this.k;
            // Keep names whole at the edges.
            x = Math.max(half, Math.min(m.width - half, x));
            const box = [x - half, y - 8 * this.k, x + half, y + 8 * this.k];
            if (this.boxes.some((b) => box[0] < b[2] && box[2] > b[0] && box[1] < b[3] && box[3] > b[1])) continue;
            this.boxes.push(box);
            labels.push({ x, y, text, below: shown.every((p) => p.altitude < 0) });
        }
        return labels;
    }

    _segment(x1, y1, x2, y2) {
        const { ctx } = this;
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.stroke();
    }

    _deepSky() {
        const { catalog, layers, font } = this.s;
        for (const o of catalog.deepsky) {
            if (o.messier ? !(layers.messier || (layers.deepsky && o.mag <= this.limits.dso)) : !(layers.deepsky && (o.mag ?? 8) <= this.limits.dso)) continue;
            const p = this._project(o.v);
            if (!p.inside) continue;
            const alpha = p.altitude < 0 ? 0.35 : 1;
            this._glyph(DSO_GLYPHS[o.type] || '%', p.x, p.y, Math.max(10, font * 0.85), this.colors.accent, alpha);
            this.placed.push({ kind: 'dso', obj: o, row: p.row, col: p.col });
            if (p.altitude > 0 && (o.mag ?? 9) <= this.limits.dso) {
                this._label(this.limits.fov <= 90 && o[lang()] ? dsoTitle(o) : o.id, p.x, p.y - 5 * this.k);
            }
        }
    }

    _stars() {
        const { catalog, layers, font } = this.s;
        const { star: limit, name: nameLimit } = this.limits;
        for (const star of catalog.stars) {
            if (star.magnitude > limit) break; // brightest first
            const p = this._project(star.v);
            if (!p.inside) continue;
            const mag = star.magnitude;
            const below = p.altitude < 0 ? 0.3 : 1;
            const [char, size] = mag < 1.5 ? ['✦', 1.15 - 0.12 * Math.max(-1, mag)] : mag < 3 ? ['•', 1.05 - 0.13 * mag] : ['·', 1.15];
            const alpha = Math.max(0.35, Math.min(1, 1.15 - 0.6 * (mag / (limit + 0.5))));
            this._glyph(char, p.x, p.y, Math.max(8, font * size) * this.starSize, this.colors.fg, alpha * below);
            if (star.name || mag < 4.5) this.placed.push({ kind: 'star', obj: star, row: p.row, col: p.col });
            if (layers.starNames && p.altitude > 0 && mag <= nameLimit && (star.name || (star.designation && this.limits.fov <= 60))) {
                this._label(starTitle(star), p.x, p.y);
            }
        }
    }

    _radiants() {
        for (const shower of activeShowers(new Date(this.s.sky.time))) {
            const p = this._project(unitVector(shower.ra, shower.dec));
            if (!p.inside || p.altitude < 0) continue;
            this._glyph(RADIANT, p.x, p.y, 14, this.colors.accent, 0.95);
            this._label(shower[lang()], p.x, p.y, { color: this.colors.accent });
            this.placed.push({ kind: 'radiant', obj: shower, row: p.row, col: p.col });
        }
    }

    /** A satellite's pass: bright in sunlight, dashed in the Earth's shadow. */
    _track() {
        const { track, sky } = this.s;
        const { ctx } = this;
        const points = track.points.map((q) => ({ ...this._place(q.altitude, q.azimuth), time: q.time, lit: q.lit }));
        ctx.strokeStyle = this.colors.accent;
        for (const lit of [true, false]) {
            ctx.globalAlpha = lit ? 0.95 : 0.4;
            ctx.lineWidth = (lit ? 2 : 1) * this.k;
            ctx.setLineDash(lit ? [] : [3 * this.k, 4 * this.k]);
            for (let i = 1; i < points.length; i++) {
                if ((points[i].lit && points[i - 1].lit) === lit) this._polyline([points[i - 1], points[i]]);
            }
        }
        ctx.setLineDash([]);
        for (const mark of track.marks) {
            const p = this._place(mark.altitude, mark.azimuth);
            if (!p.inside) continue;
            this._glyph('+', p.x, p.y, 12, this.colors.accent, 1);
            this._label(mark.label, p.x, p.y, { color: this.colors.accent, force: true });
        }
        const i = points.findIndex((p) => p.time > sky.time);
        if (i > 0) {
            const [a, b] = [points[i - 1], points[i]];
            const f = (sky.time - a.time) / (b.time - a.time);
            if (b.inside && Math.abs(b.x - a.x) < 200) {
                const [x, y] = [a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f];
                this._glyph('◆', x, y, 15, this.colors.fg, 1);
                this._label(track.name, x, y + 12 * this.k, { color: this.colors.fg, force: true });
            }
        }
    }

    /** Ring and name of the chosen star, deep-sky object or radiant. */
    _marker() {
        const { marked } = this.s;
        const p = this._project(unitVector(marked.ra, marked.dec));
        if (!p.inside) return;
        const { ctx } = this;
        ctx.globalAlpha = 1;
        ctx.strokeStyle = this.colors.accent;
        ctx.lineWidth = 1.5 * this.k;
        ctx.beginPath();
        ctx.arc(p.x, p.y, 10 * this.k, 0, 2 * Math.PI);
        ctx.stroke();
        this._label(marked.label, p.x + 7 * this.k, p.y - 10 * this.k, { color: this.colors.fg, alpha: 1, force: true, px: 12 });
    }
}
