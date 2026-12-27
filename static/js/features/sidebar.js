// The object list on wide screens: drag its edge for the width, fold it away
// with the tab on the edge.  Phones have the list as a bottom sheet instead.
import { t } from '../i18n.js';
import { el } from '../ui/dom.js';

export const LIST_WIDTH = { min: 180, standard: 260, max: 520 };
const FOLD_BELOW = 120; // dragged narrower than this the list folds away
const KEY_STEP = 20;

/** A width within the limits; the sky keeps at least half of the window. */
export function clampWidth(width, windowWidth) {
    const max = Math.max(LIST_WIDTH.min, Math.min(LIST_WIDTH.max, windowWidth / 2));
    return Math.round(Math.max(LIST_WIDTH.min, Math.min(max, Number.isFinite(width) ? width : LIST_WIDTH.standard)));
}

export class Sidebar {
    /** @param {object} o  { layout, panel (elements), width, open, onChange({width, open}) } */
    constructor(o) {
        this.o = o;
        this.width = o.width ?? LIST_WIDTH.standard;
        this.open = o.open;
        this.edge = el('div', { class: 'list-edge', role: 'separator', tabindex: 0, 'aria-orientation': 'vertical', 'aria-controls': o.panel.id });
        this.tab = el('button', { type: 'button', class: 'list-tab', 'aria-controls': o.panel.id, onclick: () => this.toggle() });
        o.layout.append(this.edge, this.tab);

        this.edge.addEventListener('pointerdown', (e) => {
            if (e.button > 0) return;
            e.preventDefault();
            this.edge.setPointerCapture(e.pointerId);
            this.left = o.layout.getBoundingClientRect().left;
            document.body.classList.add('is-resizing');
            this.edge.focus({ focusVisible: false });
        });
        this.edge.addEventListener('pointermove', (e) => {
            if (this.left === undefined) return;
            const width = e.clientX - this.left;
            this.open = width >= FOLD_BELOW;
            if (this.open) this.width = clampWidth(width, window.innerWidth);
            this.apply();
        });
        const end = () => {
            if (this.left === undefined) return;
            this.left = undefined;
            document.body.classList.remove('is-resizing');
            this._save();
        };
        this.edge.addEventListener('pointerup', end);
        this.edge.addEventListener('pointercancel', end);
        this.edge.addEventListener('dblclick', () => this._set(LIST_WIDTH.standard, true));
        this.edge.addEventListener('keydown', (e) => {
            const to = {
                ArrowLeft: () => this._set(this.width - KEY_STEP, true),
                ArrowRight: () => this._set(this.width + KEY_STEP, true),
                Home: () => this._set(LIST_WIDTH.min, true),
                End: () => this._set(LIST_WIDTH.max, true),
                Enter: () => this.toggle(),
            }[e.key];
            if (!to) return;
            e.preventDefault(); // the arrows also turn the sky
            e.stopPropagation();
            to();
        });
        window.addEventListener('resize', () => this.apply());
        this.render();
    }

    toggle() {
        this._set(this.width, !this.open);
    }

    _set(width, open) {
        this.width = clampWidth(width, window.innerWidth);
        this.open = open;
        this.apply();
        this._save();
    }

    _save() {
        this.o.onChange({ width: this.width, open: this.open });
    }

    /** Texts in the current language, then the state. */
    render() {
        this.edge.setAttribute('aria-label', t('list_width'));
        this.edge.title = t('list_width');
        this.apply();
    }

    apply() {
        // A narrow window only limits what shows, not the width chosen.
        const width = clampWidth(this.width, window.innerWidth);
        this.o.layout.style.setProperty('--list-w', `${width}px`);
        document.body.classList.toggle('list-folded', !this.open);
        this.edge.setAttribute('aria-valuemin', LIST_WIDTH.min);
        this.edge.setAttribute('aria-valuemax', LIST_WIDTH.max);
        this.edge.setAttribute('aria-valuenow', this.open ? width : 0);
        this.tab.textContent = this.open ? '‹' : '›';
        this.tab.title = t(this.open ? 'list_fold' : 'list_unfold');
        this.tab.setAttribute('aria-label', this.tab.title);
        this.tab.setAttribute('aria-expanded', String(this.open));
    }
}
