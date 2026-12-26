// The object list (left column, or bottom sheet on phones) and the detail
// panel (right column, or a sheet over the list).
import { PLANETS } from '../constants.js';
import { t } from '../i18n.js';
import { listSymbol } from '../skyGrid.js';
import { el } from './dom.js';
import { displayName, fmtDegrees, fmtNumber } from './format.js';
import { hitSymbol, hitTitle } from '../features/objectInfo.js';

const byMagnitude = (a, b) => (Number.isFinite(a.magnitude) ? a.magnitude : 99) - (Number.isFinite(b.magnitude) ? b.magnitude : 99);

export class ObjectList {
    /**
     * @param {HTMLElement} root  the list panel
     * @param {object} opts  onPick(body), onFilters()
     */
    constructor(root, opts) {
        this.root = root;
        this.opts = opts;
        this.bodies = {};
        this.filters = null;
        this.selectedName = null;
        this.titleEl = el('h2', { class: 'panel-title', id: 'list-title' });
        this.filterBtn = el('button', { type: 'button', class: 'icon-btn', onclick: () => opts.onFilters() }, '⚙');
        this.grip = el('button', { type: 'button', class: 'sheet-grip', 'aria-controls': root.id, onclick: () => this.cycleSheet() });
        this.body = el('div', { class: 'panel-body' });
        const head = el('header', { class: 'panel-head' }, this.titleEl, this.filterBtn);
        // On phones the whole title bar opens the sheet.
        head.addEventListener('click', (e) => { if (!this.filterBtn.contains(e.target)) this.cycleSheet(); });
        root.replaceChildren(this.grip, head, this.body);
        for (const handle of [this.grip, head]) dragSheet(handle, root, { onEnd: (height, speed) => this._snap(height, speed) });
        root.dataset.sheet = 'peek';
    }

    /** Phones: peek -> half -> full -> peek. */
    cycleSheet() {
        const order = ['peek', 'half', 'full'];
        const next = order[(order.indexOf(this.root.dataset.sheet) + 1) % order.length];
        this.setSheet(next);
    }

    /** After a drag: the nearest state, a flick goes on to the next one. */
    _snap(height, speed) {
        const share = height / window.innerHeight;
        if (Math.abs(speed) > 0.5) this.setSheet(speed > 0 ? (share > 0.6 ? 'half' : 'peek') : (share > 0.45 ? 'full' : 'half'));
        else this.setSheet(share < 0.28 ? 'peek' : share < 0.7 ? 'half' : 'full');
    }

    setSheet(state) {
        this.root.dataset.sheet = state;
        this.grip.setAttribute('aria-expanded', String(state !== 'peek'));
    }

    update({ bodies = this.bodies, filters = this.filters, selectedName = this.selectedName } = {}) {
        this.bodies = bodies;
        this.filters = filters;
        this.selectedName = selectedName;
        this.render();
    }

    render() {
        const all = Object.values(this.bodies || {});
        const byName = new Map(all.map((b) => [String(b.name).toLowerCase(), b]));
        const main = ['sun', 'moon', ...PLANETS].map((n) => byName.get(n)).filter(Boolean);
        const asteroids = all.filter((b) => b.type === 'asteroid' && b.altitude > 0).sort(byMagnitude);
        const comets = all.filter((b) => b.type === 'comet' && b.altitude > 0).sort(byMagnitude);
        const up = main.filter((b) => b.altitude > 0).length + asteroids.length + comets.length;

        this.titleEl.textContent = `${t('visible_objects')} (${up})`;
        this.filterBtn.title = t('magnitude_filters');
        this.filterBtn.setAttribute('aria-label', t('magnitude_filters'));
        this.grip.setAttribute('aria-label', t('toggle_list'));

        if (!all.length) {
            this.body.replaceChildren(el('p', { class: 'muted' }, t('loading')));
            return;
        }
        const section = (title, rows, empty) => el('section', { class: 'list-section' },
            el('h3', { class: 'list-heading' }, title),
            rows.length ? el('ul', { class: 'object-list' }, rows) : el('p', { class: 'muted' }, empty));

        const aMax = this.filters?.asteroidMaxMagnitude;
        const cMax = this.filters?.cometMaxMagnitude;
        this.body.replaceChildren(
            section(t('sun_moon_planets'), main.map((b) => this._row(b, fmtDegrees(b.altitude, 0))), t('no_data')),
            section(aMax != null ? `${t('asteroids')} ≤ ${fmtNumber(aMax)}` : t('asteroids'),
                asteroids.map((b) => this._row(b, fmtNumber(b.magnitude))), t('none_above_horizon')),
            section(cMax != null ? `${t('comets')} ≤ ${fmtNumber(cMax)}` : t('comets'),
                comets.map((b) => this._row(b, fmtNumber(b.magnitude))), t('none_above_horizon')));
    }

    _row(body, value) {
        const below = !(body.altitude > 0);
        const btn = el('button', {
            type: 'button', class: `object-row${below ? ' below' : ''}`,
            'aria-pressed': String(body.name === this.selectedName),
            title: below ? t('below_horizon') : null,
        },
        el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, listSymbol(body)),
        el('span', { class: 'obj-name' }, displayName(body.name)),
        el('span', { class: 'obj-value' }, value));
        btn.addEventListener('click', () => this.opts.onPick(body));
        return el('li', {}, btn);
    }
}

/**
 * Drag a bottom sheet by its handle.  ``onEnd`` gets the height it was let go
 * at and the speed (px/ms, down positive); a tap stays a click.
 */
export function dragSheet(handle, sheet, { onEnd }) {
    let drag = null;
    let moved = false;
    handle.addEventListener('pointerdown', (e) => {
        if (!matchMedia('(max-width: 767px)').matches || e.button > 0) return;
        drag = { y: e.clientY, height: sheet.getBoundingClientRect().height, last: e.clientY, time: e.timeStamp, speed: 0 };
        moved = false;
    });
    handle.addEventListener('pointermove', (e) => {
        if (!drag) return;
        const dy = e.clientY - drag.y;
        if (!moved && Math.abs(dy) < 6) return;
        if (!moved) {
            moved = true;
            handle.setPointerCapture(e.pointerId);
            sheet.classList.add('is-dragged');
        }
        drag.speed = (e.clientY - drag.last) / Math.max(1, e.timeStamp - drag.time);
        drag.last = e.clientY;
        drag.time = e.timeStamp;
        sheet.style.height = `${Math.max(40, Math.min(window.innerHeight * 0.92, drag.height - dy))}px`;
    });
    const end = () => {
        if (!drag) return;
        const { speed } = drag;
        drag = null;
        if (!moved) return;
        const { height } = sheet.getBoundingClientRect();
        sheet.classList.remove('is-dragged');
        sheet.style.height = '';
        onEnd(height, speed);
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
    // The click after a drag is not a tap.
    handle.addEventListener('click', (e) => {
        if (!moved) return;
        moved = false;
        e.preventDefault();
        e.stopPropagation();
    }, true);
}

export class DetailPanel {
    /**
     * @param {HTMLElement} root
     * @param {object} opts  onClose(), onPick(hit)
     */
    constructor(root, opts) {
        this.root = root;
        this.opts = opts;
        this.closeBtn = el('button', { type: 'button', class: 'icon-btn', onclick: () => opts.onClose() }, '×');
        this.titleEl = el('h2', { class: 'panel-title', id: 'detail-title' });
        this.body = el('div', { class: 'panel-body' });
        // Its click bubbles to the title bar below.
        this.grip = el('button', { type: 'button', class: 'sheet-grip', 'aria-controls': root.id });
        const head = el('header', { class: 'panel-head' }, this.grip, this.titleEl, this.closeBtn);
        root.replaceChildren(head, this.body);
        root.setAttribute('aria-labelledby', 'detail-title');
        // Phones: a tap opens the sheet fully and back; dragging also closes it.
        head.addEventListener('click', (e) => {
            if (!this.closeBtn.contains(e.target) && matchMedia('(max-width: 767px)').matches) this.setSheet({ peek: 'half', half: 'full', full: 'half' }[root.dataset.sheet]);
        });
        let before = 0;
        head.addEventListener('pointerdown', () => { before = root.getBoundingClientRect().height; });
        dragSheet(head, root, { onEnd: (height, speed) => this._snap(height, speed, before) });
        this.hide();
    }

    /** Phones: 'peek' (title only), 'half' or 'full'. */
    setSheet(state) {
        this.root.dataset.sheet = state;
        this.grip.setAttribute('aria-expanded', String(state === 'full'));
    }

    /** After a drag: up to the top, back to half, or away. */
    _snap(height, speed, before) {
        const share = height / window.innerHeight;
        const now = this.root.dataset.sheet;
        const full = now === 'full';
        if (speed < -0.5) this.setSheet(now === 'peek' && share < 0.5 ? 'half' : 'full');
        else if (now === 'peek' && share < 0.25 && speed <= 0.5 && height >= before * 0.6) this.setSheet('peek');
        else if (full ? share < 0.25 : speed > 0.5 || height < before * 0.6) this.opts.onClose();
        else if (speed > 0.5) this.setSheet('half');
        else this.setSheet(share > 0.62 ? 'full' : 'half');
    }

    hide() {
        this.root.hidden = true;
        this.setSheet('half');
        document.body.classList.remove('has-detail');
    }

    _show() {
        this.closeBtn.setAttribute('aria-label', t('close_label'));
        this.closeBtn.title = t('close_label');
        this.grip.setAttribute('aria-label', t('toggle_details'));
        this.root.hidden = false;
        document.body.classList.add('has-detail');
    }

    /** Several objects under the pointer: let the user pick one. */
    showChoice(hits) {
        this.titleEl.textContent = t('multiple_objects_found');
        this.body.replaceChildren(el('ul', { class: 'object-list' }, hits.map((hit) => {
            const btn = el('button', { type: 'button', class: 'object-row' },
                el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, hitSymbol(hit)),
                el('span', { class: 'obj-name' }, hitTitle(hit)),
                el('span', { class: 'obj-value' }, Number.isFinite(hit.obj.altitude) ? fmtDegrees(hit.obj.altitude, 0) : ''));
            btn.addEventListener('click', () => this.opts.onPick(hit));
            return el('li', {}, btn);
        })));
        this._show();
    }

    /** One object, as features/objectInfo.js describes it. */
    showObject({ symbol, title, rows, nodes }) {
        this.titleEl.replaceChildren(el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, symbol), ' ', title);
        this.body.replaceChildren(
            el('dl', { class: 'detail-list' }, rows.map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])),
            ...nodes);
        this._show();
    }
}
