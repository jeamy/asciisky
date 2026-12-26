// Search over everything the sky knows: bodies, stars, deep sky, constellations.
import { t } from '../i18n.js';
import { DSO_GLYPHS, dsoTitle, lang, starTitle } from '../skyLayers.js';
import { listSymbol } from '../skyGrid.js';
import { el } from '../ui/dom.js';
import { AppDialog } from '../ui/dialog.js';
import { displayName, fmtDegrees } from '../ui/format.js';

const MAX_RESULTS = 14;
export const fold = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/ß/g, 'ss');

const GREEK = { α: 'alpha', β: 'beta', γ: 'gamma', δ: 'delta', ε: 'epsilon', ζ: 'zeta', η: 'eta', θ: 'theta', ι: 'iota', κ: 'kappa', λ: 'lambda', μ: 'mu', ν: 'nu', ξ: 'xi', ο: 'omicron', π: 'pi', ρ: 'rho', σ: 'sigma', τ: 'tau', υ: 'upsilon', φ: 'phi', χ: 'chi', ψ: 'psi', ω: 'omega' };
const spelled = (s) => String(s || '').replace(/[α-ω]/g, (c) => GREEK[c] || c);

/** "NGC224" also as "NGC 224". */
const spaced = (id) => id?.replace(/^([A-Za-z]+)(\d)/, '$1 $2');

/** Middle of a constellation as J2000 coordinates. */
export function figureCentre(figure, byHip) {
    const sum = [0, 0, 0];
    for (const hip of new Set([...figure.lines.flat(), ...(figure.stars || [])])) {
        const star = byHip.get(hip);
        if (star) star.v.forEach((c, i) => { sum[i] += c; });
    }
    const n = Math.hypot(...sum) || 1;
    return {
        ra: ((Math.atan2(sum[1], sum[0]) * 180) / Math.PI + 360) % 360,
        dec: (Math.asin(sum[2] / n) * 180) / Math.PI,
    };
}

/** All that can be found: { kind, obj, title, sub, symbol, keys, rank }. */
export function buildIndex({ bodies, catalog, figures }) {
    const index = [];
    const add = (kind, obj, title, sub, symbol, names, rank) => index.push({ kind, obj, title, sub, symbol, rank, keys: names.filter(Boolean).map(fold) });
    for (const b of Object.values(bodies || {})) {
        add('body', b, displayName(b.name), t(b.type || 'solar_system'), listSymbol(b), [displayName(b.name), b.name], b.type ? 2 : 0);
    }
    if (!catalog) return index;
    for (const c of figures || []) add('constellation', c, c[lang()], t('constellation'), '✧', [c.de, c.en, c.la, c.id], 1);
    for (const o of catalog.deepsky) add('dso', o, dsoTitle(o), t(`dso_${o.type}`), DSO_GLYPHS[o.type] || '%', [o.id, spaced(o.id), o.cat, spaced(o.cat), o.de, o.en], o.messier ? 1.5 : 3);
    for (const s of catalog.stars) {
        if (s.name || s.designation) add('star', s, starTitle(s), [s.name && s.designation, t('star')].filter(Boolean).join(' · '), '✦', [s.name, s.designation, spelled(s.designation), `hip ${s.hip}`], s.name ? 1 : 4);
    }
    return index;
}

export function searchIndex(index, text) {
    const q = fold(text).trim();
    if (!q) return [];
    const found = [];
    for (const item of index) {
        let score = Infinity;
        for (const key of item.keys) {
            if (key === q) score = Math.min(score, 0);
            else if (key.startsWith(q)) score = Math.min(score, 1);
            else if (key.includes(` ${q}`)) score = Math.min(score, 2);
            else if (q.length > 2 && key.includes(q)) score = Math.min(score, 3);
        }
        if (score < Infinity) found.push({ item, score: score * 10 + item.rank });
    }
    return found.sort((a, b) => a.score - b.score || a.item.title.length - b.item.title.length).slice(0, MAX_RESULTS).map((f) => f.item);
}

export class SearchDialog {
    /** @param {object} o  { source(): {bodies, catalog, figures}, sky(), onPick(item) } */
    constructor(o) {
        this.o = o;
        this.dialog = new AppDialog('search-dialog');
    }

    open() {
        const index = buildIndex(this.o.source());
        const sky = this.o.sky();
        this.dialog.setTitle(t('search_sky'));
        const input = el('input', { type: 'search', id: 'sky-search', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', enterkeyhint: 'search', placeholder: t('search_sky_hint'), 'aria-label': t('search_sky') });
        const results = el('ul', { class: 'object-list' });
        const status = el('p', { class: 'muted', role: 'status' });
        let shown = [];
        const pick = (item) => { this.dialog.close(); this.o.onPick(item); };
        const update = () => {
            shown = searchIndex(index, input.value);
            status.textContent = input.value.trim() && !shown.length ? t('no_results_found') : '';
            results.replaceChildren(...shown.map((item) => {
                const at = item.kind === 'constellation' ? figureCentre(item.obj, this.o.source().catalog.byHip) : item.obj;
                const altitude = item.kind === 'body' ? item.obj.altitude : sky?.toAltAz(at.ra, at.dec).altitude;
                return el('li', {}, el('button', { type: 'button', class: `object-row two-lines${altitude > 0 ? '' : ' below'}`, onclick: () => pick(item) },
                    el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, item.symbol),
                    el('span', { class: 'obj-name' }, item.title, el('small', {}, item.sub)),
                    el('span', { class: 'obj-value', title: t('altitude') }, fmtDegrees(altitude, 0))));
            }));
        };
        input.addEventListener('input', update);
        const form = el('form', { role: 'search' }, input);
        form.addEventListener('submit', (e) => { e.preventDefault(); if (shown[0]) pick(shown[0]); });
        this.dialog.setBody(form, status, results);
        this.dialog.open();
        input.focus();
    }
}
