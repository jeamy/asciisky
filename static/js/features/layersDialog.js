// Which layers show, and whose constellations.
import { LAYERS } from '../constants.js';
import { t } from '../i18n.js';
import { DSO_GLYPHS, lang } from '../skyLayers.js';
import { el } from '../ui/dom.js';
import { AppDialog } from '../ui/dialog.js';

const SYMBOLS = {
    stars: '•', starNames: 'Aa', constellations: '✦', milkyway: '░', messier: 'M', deepsky: DSO_GLYPHS.galaxy, guides: '+', radiants: '✺', grid: '⌗',
};

export class LayersDialog {
    /** @param {object} o  { layers(), culture(), cultures(), onLayer(key, on), onCulture(id) } */
    constructor(o) {
        this.o = o;
        this.dialog = new AppDialog('layers-dialog');
    }

    open() {
        this.render();
        this.dialog.open();
    }

    render() {
        this.dialog.setTitle(t('layers'));
        const on = this.o.layers();
        const rows = LAYERS.map(([key]) => {
            const box = el('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: on[key] });
            box.addEventListener('change', () => this.o.onLayer(key, box.checked));
            return el('label', { class: 'switch-row' },
                el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, SYMBOLS[key]),
                el('span', {}, t(`layer_${key}`), el('small', {}, t(`layer_${key}_desc`))), box);
        });
        const cultures = this.o.cultures();
        const select = el('select', { id: 'culture-select' }, cultures.map((c) => el('option', { value: c.id, selected: c.id === this.o.culture() }, c[lang()])));
        select.addEventListener('change', () => this.o.onCulture(select.value));
        this.dialog.setBody(el('div', { class: 'switch-list' }, rows),
            el('h3', {}, el('label', { for: 'culture-select' }, t('sky_culture'))), select,
            el('p', { class: 'dialog-hint' }, t('sky_culture_hint')));
    }
}
