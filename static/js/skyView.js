// The sky stage: one persistent DOM (text grid, SVG layers, labels) that is
// re-filled on every render, never rebuilt.  Rendering is batched per frame;
// gestures use Pointer Events for mouse, pen and touch alike.
import { CONFIG, ASCII_ART, GRID_SYMBOLS } from './constants.js';
import { SkyGeometry, buildSkyGrid } from './skyGrid.js';
import { daylightColors } from './daylight.js';
import { drawGrid, drawFigureLabels } from './overlays.js';
import { DSO_GLYPHS, LEGEND, SkyLayers, unzoom } from './skyLayers.js';
import { SkyTransform } from './astro.js';
import { t } from './i18n.js';
import { el, svgEl } from './ui/dom.js';

const FOVS = CONFIG.FOV_LEVELS;               // [360 .. 40]
const ZOOMS = CONFIG.PLANISPHERE_ZOOM_LEVELS; // [1, 1.5, 2, 3]
const HORIZON_ROWS = CONFIG.SKY_ROWS;
const HORIZON_COLS = CONFIG.SKY_COLS;
const TAP_SLOP_PX = 6;
const TWIST_SLOP_DEG = 5; // two fingers turn the planisphere only on purpose
const PING_MS = 3000;
const ALMOST_WHOLE = 1.15; // a planisphere zoomed less than this goes back to 1
// Glyphs drawn as fixed one-cell boxes, so a symbol from a fallback font can
// never shift the rest of its row.  Box drawing (U+2500..257F) stays text.
const SYMBOL_RE = /[←-⓿▀-⯿]/;

// Cells the themes style on their own.
const CELL_CLASSES = {
    [ASCII_ART.SELECTED_OBJECT]: 'g g-selected',
    [GRID_SYMBOLS.moon]: 'g g-moon',
    [GRID_SYMBOLS.sun]: 'g g-sun',
};

const COARSE = matchMedia('(pointer: coarse)');
const wrap360 = (deg) => ((deg % 360) + 360) % 360;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

export class SkyView {
    /**
     * @param {HTMLElement} host  the viewport element (its size decides the grid)
     * @param {object} opts  onSelect(hits, point), onViewChange(view), onViewCommit(view), onGrab()
     */
    constructor(host, opts = {}) {
        this.host = host;
        this.opts = opts;
        this.view = {
            mode: 'horizon', centerAz: 180, fov: 360, rotation: 0, zoom: 1, panX: 0, panY: 0,
            centerAlt: null, // zoomed horizon: altitude of the view centre (null = horizon near the bottom)
        };
        this.layers = { grid: true };
        this.bodies = [];
        this.catalog = null;   // catalog.js
        this.figures = null;   // constellations of the chosen culture
        this.place = null;     // { date (ms), latitude, longitude }
        this.track = null;     // a satellite's pass
        this.marked = null;    // the chosen star, deep-sky object or radiant
        this.selectedName = null;
        this.labels = { north: 'N', east: 'E', south: 'S', west: 'W' };
        this.displayName = (n) => n;
        this._pending = false;
        this._pointers = new Map();
        this._ratio = null;
        this._mount();
    }

    // ----- public state -----

    setView(patch) {
        const v = this.view;
        if (patch.mode && patch.mode !== v.mode) {
            v.panX = 0;
            v.panY = 0;
        }
        Object.assign(v, patch);
        v.centerAz = wrap360(v.centerAz);
        v.rotation = wrap360(v.rotation);
        if (!(v.fov >= FOVS.at(-1) && v.fov <= 360)) v.fov = 360;
        if (!(v.zoom >= 1 && v.zoom <= ZOOMS.at(-1))) v.zoom = 1;
        if (v.zoom === 1) { v.panX = 0; v.panY = 0; }
        this.scheduleRender();
    }

    setBodies(bodies) {
        this.bodies = Object.values(bodies || {});
        this.scheduleRender();
    }

    setCatalog(catalog) { this.catalog = catalog; this.scheduleRender(); }
    setFigures(figures) { this.figures = figures; this.scheduleRender(); }
    /** Time (ms) and place of the fixed sky. */
    setPlace(date, latitude, longitude) { this.place = { date, latitude, longitude }; this.scheduleRender(); }
    setTrack(track) { this.track = track; this.scheduleRender(); }
    setMarked(marked) { this.marked = marked; this.scheduleRender(); }

    /** The transformation of the current time and place, or null. */
    get sky() {
        const p = this.place;
        if (!p) return null;
        if (!this._sky || this._sky.time !== p.date || this._sky.latitude !== p.latitude || this._sky.longitude !== p.longitude) {
            this._sky = new SkyTransform(p.date, p.latitude, p.longitude);
        }
        return this._sky;
    }

    /** Turn towards a direction, as far as the view can move. */
    lookAt(altitude, azimuth) {
        const v = this.view;
        if (v.mode === 'planisphere') {
            if (v.zoom > 1) this.setView({ zoom: 1 });
            if (this._geo && !this._geo.projectExact(altitude, azimuth).inside) {
                // Far below the horizon, beyond the edge: only the horizon view shows it.
                this.setView({ mode: 'horizon' });
                this.render();
                this.lookAt(altitude, azimuth);
                return;
            }
        } else if (v.fov < 360) {
            const geo = this._geo;
            let centerAlt = null;
            if (geo?.zoomed) {
                // Keep the horizon in the picture, unless the object is far below it.
                const usual = Math.max(altitude, 0.6 * geo.halfSpan);
                centerAlt = geo.clampAlt(altitude < usual - 0.8 * geo.halfSpan ? altitude + 0.5 * geo.halfSpan : usual);
            }
            this.setView({ centerAz: azimuth, centerAlt });
        }
        this._commit();
    }

    setLayers(patch) { Object.assign(this.layers, patch); this.scheduleRender(); }
    setSelected(name) { this.selectedName = name || null; this.scheduleRender(); }

    setLanguage(labels, displayName) {
        this.labels = labels;
        this.displayName = displayName;
        this._ratio = null; // glyph widths of the labels' font do not change, but re-measure anyway
        this.scheduleRender();
    }

    /** Step the field of view (horizon) or the zoom (planisphere); +1 = closer. */
    stepZoom(dir) {
        const v = this.view;
        const flat = v.mode === 'planisphere';
        // Levels from far to near; the next one from wherever a pinch left the view.
        const near = flat ? ZOOMS.map((z) => z) : FOVS.map((f) => 360 / f);
        const now = flat ? v.zoom : 360 / v.fov;
        const next = dir > 0 ? near.find((n) => n > now * 1.01) : near.findLast((n) => n < now * 0.99);
        if (next) this.zoomBy(next / now, null, true);
    }

    /** Zoom by a factor around a point of the screen (default: the middle). */
    zoomBy(factor, point = null, exact = false) {
        const v = this.view;
        const box = this.host.getBoundingClientRect();
        const dx = point ? point.x - (box.left + box.width / 2) : 0;
        const dy = point ? point.y - (box.top + box.height / 2) : 0;
        if (v.mode === 'planisphere') {
            const zoom = clamp(v.zoom * factor, 1, ZOOMS.at(-1));
            if (zoom === v.zoom) return;
            const f = zoom / v.zoom;
            const pan = this._clampPan(dx - (dx - v.panX) * f, dy - (dy - v.panY) * f, zoom);
            this.setView({ zoom, ...pan });
        } else {
            let fov = clamp(v.fov / factor, FOVS.at(-1), 360);
            // Between 240 and 360 degrees there is no good picture: jump over it.
            if (fov > 240 && !exact) fov = factor > 1 ? 240 : 360;
            fov = Math.round(fov * 10) / 10;
            if (fov === v.fov) return;
            if (fov === 360) {
                // Back at 360 degrees the whole sky shows: forget the altitude.
                this.setView({ fov, centerAlt: null });
            } else {
                const before = this._degPerPx();
                const after = (before * fov) / v.fov;
                const patch = { fov, centerAz: v.centerAz + dx * (before - after) };
                if (this._geo?.zoomed) patch.centerAlt = this._geo.centerAlt - dy * (before - after);
                this.setView(patch);
            }
        }
        this._commitSoon();
    }

    _commitSoon() {
        clearTimeout(this._commitTimer);
        this._commitTimer = setTimeout(() => {
            if (!this._pointers.size) this._settle();
            this._commit();
        }, 250);
    }

    /** Barely zoomed looks like the whole planisphere: then one finger must turn it, not move it. */
    _settle() {
        const v = this.view;
        if (v.mode === 'planisphere' && v.zoom > 1 && v.zoom < ALMOST_WHOLE) this.setView({ zoom: 1 });
    }

    /** Two fingers turning: the planisphere follows, around the point between them. */
    _followTwist(g, middle) {
        const v = this.view;
        if (v.mode !== 'planisphere') return;
        const angle = this._pinchAngle();
        const delta = wrap360(angle - g.twist + 180) - 180;
        if (!g.twisting && Math.abs(delta) < TWIST_SLOP_DEG) return;
        g.twist = angle;
        if (!g.twisting) {
            g.twisting = true; // from here on, without a jump by the slop
            return;
        }
        const box = this.host.getBoundingClientRect();
        const [mx, my] = [middle.x - (box.left + box.width / 2), middle.y - (box.top + box.height / 2)];
        const [s, c] = [Math.sin(delta * Math.PI / 180), Math.cos(delta * Math.PI / 180)];
        const [dx, dy] = [v.panX - mx, v.panY - my];
        this.setView({
            rotation: v.rotation + delta,
            ...(v.zoom > 1 ? this._clampPan(mx + dx * c - dy * s, my + dx * s + dy * c) : {}),
        });
        this._commitSoon();
    }

    /** Turn the view: azimuth (horizon) or rotation (planisphere) in degrees. */
    turn(deg) {
        if (this.view.mode === 'planisphere') this.setView({ rotation: this.view.rotation + deg });
        else this.setView({ centerAz: this.view.centerAz + deg });
        this._commit();
    }

    /** Look up (+) or down (-) by ``deg`` degrees; only a zoomed horizon view has room. */
    tilt(deg) {
        const geo = this._geo;
        if (this.view.mode !== 'horizon' || !geo?.zoomed) return;
        this.setView({ centerAlt: geo.clampAlt(geo.centerAlt + deg) });
    }

    /** Rings around the chosen object for three seconds, to find it at a glance. */
    ping() {
        this._endPing();
        this._ping = el('div', { class: 'sky-ping', 'aria-hidden': 'true' }, el('span'), el('span'), el('span'));
        this.stage.append(this._ping);
        this._pingTimer = setTimeout(() => this._endPing(), PING_MS);
        this.scheduleRender();
    }

    _endPing() {
        clearTimeout(this._pingTimer);
        this._ping?.remove();
        this._ping = null;
    }

    /** Where the chosen object is drawn, in px of the stage; null when out of view. */
    _chosenPoint() {
        const m = this._metrics;
        if (!m) return null;
        let p = null;
        if (this.selectedName) p = [...this._positions].find(([body]) => body.name === this.selectedName)?.[1];
        else if (this.marked && this.sky) {
            const d = this.sky.toAltAz(this.marked.ra, this.marked.dec);
            p = this._geo.projectExact(d.altitude, d.azimuth);
            if (!p.inside) p = null;
        }
        return p ? { x: (p.col + 0.5) * m.cw, y: (p.row + 0.5) * m.ch } : null;
    }

    /** Height of the chosen object on the screen, or null. */
    chosenY() {
        const p = this._chosenPoint();
        if (!p) return null;
        const box = this.stage.getBoundingClientRect();
        return box.top + (p.y / this._metrics.height) * box.height;
    }

    _placePing() {
        if (!this._ping) return;
        const p = this._chosenPoint();
        this._ping.hidden = !p;
        if (p) {
            this._ping.style.left = `${p.x}px`;
            this._ping.style.top = `${p.y}px`;
        }
    }

    scheduleRender() {
        if (this._pending) return;
        this._pending = true;
        requestAnimationFrame(() => {
            this._pending = false;
            this._noteMotion();
            this.render();
        });
    }

    /** While frames follow each other the glow of the text is off: blurring it costs more than all the drawing. */
    _noteMotion() {
        const now = performance.now();
        if (now - (this._lastFrame || 0) < 600) {
            this.host.classList.add('is-moving');
            clearTimeout(this._still);
            this._still = setTimeout(() => this.host.classList.remove('is-moving'), 700);
        }
        this._lastFrame = now;
    }

    // ----- DOM -----

    _mount() {
        this.pre = el('pre', { class: 'sky-text', 'aria-hidden': 'true' });
        this.gridSvg = svgEl('svg', { class: 'sky-layer sky-grid', 'aria-hidden': 'true' });
        this.canvas = el('canvas', { class: 'sky-layer sky-fixed', 'aria-hidden': 'true' });
        this.fixed = new SkyLayers(this.canvas);
        this.conSvg = svgEl('svg', { class: 'sky-layer sky-constellations', 'aria-hidden': 'true' });
        this.labelLayer = el('div', { class: 'sky-labels', 'aria-hidden': 'true' });
        this.stage = el('div', { class: 'sky-stage' }, this.canvas, this.gridSvg, this.pre, this.conSvg, this.labelLayer);
        this.probe = el('span', { class: 'sky-probe', 'aria-hidden': 'true' });
        this.legend = el('ul', { class: 'sky-legend', hidden: true });
        this.host.replaceChildren(this.stage, this.probe, this.legend);

        new ResizeObserver(() => this.scheduleRender()).observe(this.host);
        document.fonts?.ready?.then(() => { this._ratio = null; this.scheduleRender(); });

        this.host.addEventListener('pointerdown', (e) => this._onDown(e));
        this.host.addEventListener('pointermove', (e) => this._onMove(e));
        this.host.addEventListener('pointerup', (e) => this._onUp(e));
        this.host.addEventListener('pointercancel', (e) => this._onUp(e, true));
        this.host.addEventListener('wheel', (e) => this._onWheel(e), { passive: false });
    }

    /** Glyph advance and line height per px of font size, measured once. */
    _glyphRatio() {
        if (this._ratio) return this._ratio;
        this.probe.style.fontSize = '100px';
        this.probe.textContent = '0'.repeat(50) + '\n' + '0'.repeat(50);
        const r = this.probe.getBoundingClientRect();
        this._ratio = { w: r.width / 50 / 100 || 0.6, h: r.height / 2 / 100 || 1.15 };
        this.probe.textContent = '';
        return this._ratio;
    }

    /** Font size and grid size for the host's size and the current view. */
    _layout() {
        const W = Math.max(1, this.host.clientWidth);
        const H = Math.max(1, this.host.clientHeight);
        const { w: rw, h: rh } = this._glyphRatio();
        const v = this.view;
        let font = Math.min(CONFIG.MAX_FONT_PX, W / (HORIZON_COLS * rw), H / (HORIZON_ROWS * rh));
        // A part of the horizon: readable glyphs, as many columns as fit.  The
        // planisphere always takes the horizon's font (for the same field of
        // view) and fills the whole area with it.
        if (v.fov < 360) font = Math.max(COARSE.matches ? CONFIG.MIN_FONT_PX_TOUCH : CONFIG.MIN_FONT_PX, font);
        if (v.mode === 'planisphere') {
            const cols = clamp(Math.floor(W / (font * rw)), 24, 240);
            const rows = clamp(Math.floor(H / (font * rh)), 12, 120);
            const aspect = rh / rw;
            // The horizon circle as large as fits, with room for N/E/S/W outside.
            const radius = Math.max(4, Math.min(Math.floor(cols / 2), Math.floor(rows / 2) * aspect) - 2.5);
            return { font, cols, rows, aspect, radius };
        }
        let cols = HORIZON_COLS;
        if (v.fov < 360) cols = clamp(Math.floor(W / (font * rw)), 24, 160);
        const rows = clamp(Math.floor(H / (font * rh)), 21, HORIZON_ROWS);
        return { font, cols, rows, aspect: rh / rw };
    }

    render() {
        const v = this.view;
        const lay = this._layout();
        this.pre.style.fontSize = `${lay.font}px`;
        this.probe.style.fontSize = `${lay.font}px`;
        const geo = new SkyGeometry({
            mode: v.mode,
            cols: lay.cols,
            rows: lay.rows,
            fovDeg: v.fov,
            centerAz: v.centerAz,
            rotation: v.rotation,
            staticRotation: CONFIG.PLANISPHERE_ROTATION,
            aspect: lay.aspect,
            centerAlt: v.centerAlt,
            radius: lay.radius,
        });
        const built = buildSkyGrid(geo, this.bodies, {
            selectedName: this.selectedName,
            labels: this.labels,
            displayName: this.displayName,
        });
        this._fillText(built.grid);

        const m = {
            cw: this.pre.offsetWidth / lay.cols || lay.font * this._ratio.w,
            ch: this.pre.offsetHeight / lay.rows || lay.font * this._ratio.h,
        };
        m.width = m.cw * lay.cols;
        m.height = m.ch * lay.rows;
        this.stage.style.width = `${m.width}px`;
        this.stage.style.height = `${m.height}px`;
        this.stage.style.transform = v.mode === 'planisphere' && v.zoom !== 1
            ? `translate(${v.panX}px, ${v.panY}px) scale(${v.zoom})` : '';
        this.stage.style.setProperty('--unzoom', unzoom(v).toFixed(4));
        this.host.dataset.mode = v.mode;
        const daylight = daylightColors(this.bodies.find((b) => b?.name === 'sun')?.altitude);
        this.host.style.setProperty('--sky-top', daylight.top);
        this.host.style.setProperty('--sky-low', daylight.low);
        this.stage.style.setProperty('--horizon-y', `${(geo.horizonRow + 0.5) * m.ch}px`);

        drawGrid(this.gridSvg, geo, m, { showGrid: this.layers.grid });
        // Names of stars keep clear of the bodies and of the chosen one's label.
        const reserved = [...built.positions].map(([body, p]) => {
            const half = body.name === this.selectedName ? (this.displayName(body.name).length + 9) / 2 : 1;
            const top = body.type && body.name !== this.selectedName ? 1 : 0; // small bodies carry their name above
            return [(p.col + 0.5 - (top ? 6 : half)) * m.cw, (p.row - top) * m.ch, (p.col + 0.5 + (top ? 6 : half)) * m.cw, (p.row + (half > 1 ? 2 : 1)) * m.ch];
        });
        const fixed = this.fixed.draw({
            geo, m, view: v, sky: this.sky, catalog: this.catalog, figures: this.figures,
            layers: this.layers, track: this.track, marked: this.marked, font: lay.font, reserved,
        });
        this._fixedPlaced = fixed.placed;
        drawFigureLabels(this.conSvg, m, fixed.figureLabels);
        this._updateLegend();
        this._drawLabels(built.positions, m);

        this._geo = geo;
        this._metrics = m;
        this._positions = built.positions;
        this._placePing();
        this.opts.onViewChange?.({ ...v, cols: lay.cols, rows: lay.rows });
    }

    /** Explains the signs of the deep-sky objects in view; gone when there are none. */
    _updateLegend() {
        const seen = new Set(this._fixedPlaced.filter((p) => p.kind === 'dso').map((p) => DSO_GLYPHS[p.obj.type] || '%'));
        const entries = LEGEND.filter(([sign]) => seen.has(sign)).map(([sign, key]) => [sign, t(key)]);
        const key = entries.join('|');
        if (key === this._legendKey) return;
        this._legendKey = key;
        this.legend.hidden = !entries.length;
        this.legend.replaceChildren(...entries.map(([sign, text]) => el('li', {}, el('span', { class: 'legend-sign' }, sign), text)));
    }

    _fillText(grid) {
        const frag = document.createDocumentFragment();
        grid.forEach((row, r) => {
            let run = '';
            for (const cell of row) {
                if (SYMBOL_RE.test(cell)) {
                    if (run) { frag.append(run); run = ''; }
                    const cls = CELL_CLASSES[cell] || 'g';
                    frag.append(el('span', { class: cls }, cell));
                } else {
                    run += cell;
                }
            }
            if (r < grid.length - 1) run += '\n';
            if (run) frag.append(run);
        });
        this.pre.replaceChildren(frag);
    }

    _drawLabels(positions, m) {
        const nodes = [];
        const { BRIGHT_MINOR_PLANET_MAG_THRESHOLD: aMax, BRIGHT_COMET_MAG_THRESHOLD: cMax } = CONFIG.LABELS;
        for (const [body, pos] of positions) {
            if (!Number.isFinite(body.magnitude) || body.name === this.selectedName) continue;
            const isAst = body.type === 'asteroid';
            const isCom = body.type === 'comet';
            if (!((isAst && body.magnitude < aMax) || (isCom && body.magnitude < cMax))) continue;
            const label = el('span', { class: 'sky-label' }, `${this.displayName(body.name)} ${body.magnitude.toFixed(1)}`);
            label.style.left = `${(pos.col + 0.5) * m.cw}px`;
            label.style.top = `${pos.row * m.ch}px`;
            nodes.push(label);
        }
        this.labelLayer.replaceChildren(...nodes);
    }

    // ----- hit test -----

    /** Bodies and objects of the fixed sky near a screen point, nearest first. */
    hitTest(clientX, clientY, coarse = false) {
        if (!this._geo) return [];
        const rect = this.stage.getBoundingClientRect();
        const col = ((clientX - rect.left) / rect.width) * this._geo.cols - 0.5;
        const row = ((clientY - rect.top) / rect.height) * this._geo.rows - 0.5;
        const radius = coarse ? 2.5 : 1.5;
        const hits = [];
        for (const [body, pos] of this._positions || []) {
            const d = this._geo.cellDistance({ row, col }, pos);
            if (d <= radius) hits.push({ kind: 'body', obj: body, d });
        }
        for (const p of this._fixedPlaced || []) {
            const d = this._geo.cellDistance({ row, col }, p);
            // Among the many stars, bodies and the brighter stars come first.
            const handicap = p.kind === 'star' ? 0.4 + Math.max(0, p.obj.magnitude) * 0.15 : 0.2;
            if (d <= radius) hits.push({ kind: p.kind, obj: p.obj, d: d + handicap });
        }
        hits.sort((a, b) => a.d - b.d);
        return hits;
    }

    // ----- gestures -----

    _onDown(e) {
        if (e.button !== undefined && e.button > 0) return;
        this.host.setPointerCapture?.(e.pointerId);
        this._stopInertia();
        this.opts.onGrab?.();
        this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (this._pointers.size === 1) {
            this._gesture = {
                startX: e.clientX, startY: e.clientY, lastX: e.clientX, lastY: e.clientY,
                startTime: performance.now(), moved: false, samples: [],
                angle: this._angleAt(e.clientX, e.clientY),
            };
        } else if (this._pointers.size === 2) {
            this._gesture = { pinch: this._pinchDistance(), twist: this._pinchAngle(), moved: true };
        }
    }

    _onMove(e) {
        if (!this._pointers.has(e.pointerId)) return;
        this._pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
        const g = this._gesture;
        if (!g) return;
        if (g.pinch) {
            const d = this._pinchDistance();
            const [a, b] = [...this._pointers.values()];
            const middle = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
            if (g.middle) this._pan(middle.x - g.middle.x, middle.y - g.middle.y);
            g.middle = middle;
            this._followTwist(g, middle);
            // Out of the full circle only with a clear gesture.
            const threshold = this.view.mode === 'horizon' && this.view.fov > 200 ? 1.2 : 1.01;
            const f = d / g.pinch;
            if (f > threshold || f < 1 / threshold) { this.zoomBy(f, middle); g.pinch = d; }
            return;
        }
        if (!g.moved && Math.hypot(e.clientX - g.startX, e.clientY - g.startY) < TAP_SLOP_PX) return;
        g.moved = true;
        const dx = e.clientX - g.lastX;
        const dy = e.clientY - g.lastY;
        g.lastX = e.clientX;
        g.lastY = e.clientY;
        const v = this.view;
        if (v.mode === 'planisphere' && v.zoom > 1) {
            this.setView(this._clampPan(v.panX + dx, v.panY + dy));
        } else if (v.mode === 'planisphere') {
            const a = this._angleAt(e.clientX, e.clientY);
            if (this._nearCentre(e.clientX, e.clientY)) {
                // Close to the centre a tiny move is a huge angle.
                g.angle = a;
                return;
            }
            let delta = a - g.angle;
            if (delta > 180) delta -= 360;
            if (delta < -180) delta += 360;
            g.angle = a;
            this.setView({ rotation: v.rotation + delta });
            g.samples.push({ t: performance.now(), v: delta });
        } else {
            const deg = -dx * this._degPerPx();
            const patch = { centerAz: v.centerAz + deg };
            const geo = this._geo;
            if (geo?.zoomed && this._metrics) {
                // Grab the sky: dragging down brings higher altitudes into view.
                // Start from the clamped value, so a drag past the zenith does not stick.
                patch.centerAlt = geo.clampAlt(geo.centerAlt + (dy * geo.degPerRow) / this._metrics.ch);
                geo.centerAlt = patch.centerAlt;
            }
            this.setView(patch);
            g.samples.push({ t: performance.now(), v: deg });
        }
        if (g.samples.length > 6) g.samples.shift();
    }

    _onUp(e, cancelled = false) {
        if (!this._pointers.has(e.pointerId)) return;
        this._pointers.delete(e.pointerId);
        const g = this._gesture;
        if (this._pointers.size > 0) {
            // One finger of a pinch lifted: no tap, no drag until all are up.
            if (g) g.pinch = null;
            this._settle();
            this._commit();
            this._gesture = null;
            return;
        }
        this._gesture = null;
        if (!g || cancelled) return;
        if (!g.moved && !g.pinch) {
            if (performance.now() - g.startTime < 600) {
                const coarse = e.pointerType === 'touch' || matchMedia('(pointer: coarse)').matches;
                this.opts.onSelect?.(this.hitTest(e.clientX, e.clientY, coarse));
            }
            return;
        }
        this._startInertia(g.samples);
    }

    _onWheel(e) {
        e.preventDefault();
        // A notch of a wheel is about 100 px; a touchpad sends many small steps.
        const px = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY;
        this._wheel = (this._wheel || 0) + clamp(px, -150, 150);
        const threshold = this.view.mode === 'horizon' && this.view.fov > 200 ? 60 : 4;
        if (Math.abs(this._wheel) < threshold) return;
        this.zoomBy(Math.exp(-this._wheel / 500), { x: e.clientX, y: e.clientY });
        this._wheel = 0;
    }

    _degPerPx() {
        const m = this._metrics;
        const inner = (this._geo?.cols || HORIZON_COLS) - 2;
        return m ? this.view.fov / (inner * m.cw) : 0.5;
    }

    _angleAt(x, y) {
        const r = this.stage.getBoundingClientRect();
        return Math.atan2(y - (r.top + r.height / 2), x - (r.left + r.width / 2)) * 180 / Math.PI;
    }

    _nearCentre(x, y) {
        const r = this.stage.getBoundingClientRect();
        return Math.hypot(x - (r.left + r.width / 2), y - (r.top + r.height / 2)) < 20;
    }

    _pinchAngle() {
        const [a, b] = [...this._pointers.values()];
        return a && b ? Math.atan2(b.y - a.y, b.x - a.x) * 180 / Math.PI : 0;
    }

    _pinchDistance() {
        const [a, b] = [...this._pointers.values()];
        return a && b ? Math.hypot(a.x - b.x, a.y - b.y) : 1;
    }

    /** Move the picture under two fingers. */
    _pan(dx, dy) {
        const v = this.view;
        if (v.mode === 'planisphere') {
            if (v.zoom > 1) this.setView(this._clampPan(v.panX + dx, v.panY + dy));
            return;
        }
        const perPx = this._degPerPx();
        const patch = { centerAz: v.centerAz - dx * perPx };
        if (this._geo?.zoomed) patch.centerAlt = this._geo.centerAlt = this._geo.clampAlt(this._geo.centerAlt + dy * perPx);
        this.setView(patch);
    }

    _clampPan(x, y, z = this.view.zoom) {
        const m = this._metrics;
        if (!m) return { panX: x, panY: y };
        const maxX = (m.width * (z - 1)) / 2;
        const maxY = (m.height * (z - 1)) / 2;
        return { panX: clamp(x, -maxX, maxX), panY: clamp(y, -maxY, maxY) };
    }

    _startInertia(samples) {
        const recent = samples.filter((s) => performance.now() - s.t < 100);
        if (recent.length < 2 || matchMedia('(prefers-reduced-motion: reduce)').matches) {
            this._commit();
            return;
        }
        const span = Math.max(16, recent[recent.length - 1].t - recent[0].t);
        let velocity = (recent.reduce((s, x) => s + x.v, 0) / span) * 16; // degrees per frame
        const key = this.view.mode === 'planisphere' ? 'rotation' : 'centerAz';
        const step = () => {
            velocity *= 0.92;
            if (Math.abs(velocity) < 0.05) {
                this._inertia = null;
                this._commit();
                return;
            }
            this.setView({ [key]: this.view[key] + velocity });
            this._inertia = requestAnimationFrame(step);
        };
        this._inertia = requestAnimationFrame(step);
    }

    _stopInertia() {
        if (this._inertia) {
            cancelAnimationFrame(this._inertia);
            this._inertia = null;
            this._commit();
        }
    }

    _commit() {
        this.opts.onViewCommit?.({ ...this.view });
    }
}
