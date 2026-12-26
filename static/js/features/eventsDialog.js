// The sky calendar: events of the next year, from /api/events and the shower list.
import { API_ENDPOINTS, GRID_SYMBOLS, MOON_PHASE_SYMBOLS } from '../constants.js';
import { t } from '../i18n.js';
import { getJson, query } from '../skyData.js';
import { lang } from '../skyLayers.js';
import { SHOWERS, nextPeak } from '../showers.js';
import { el } from '../ui/dom.js';
import { AppDialog, statusLine } from '../ui/dialog.js';
import { compassPoint, displayName, fmtClock, fmtDate, fmtNumber, locale } from '../ui/format.js';

const PHASES = new Set(['new_moon', 'first_quarter', 'full_moon', 'last_quarter']);

/** The moment an event is shown at: a close approach when it looks best from here. */
const shownAt = (event) => Date.parse(event.best || event.time);

function meetingText(event, zone) {
    if (!event.visible) return `${t('event_conjunction')}, ${fmtNumber(event.angle)}° · ${t('event_not_visible')}`;
    const clock = (iso) => fmtClock(iso, zone).slice(0, 5);
    return `${fmtNumber(event.best_angle)}° ${t('event_apart')} · ${event.altitude}° ${t('event_high_in')} ${compassPoint(event.azimuth)} · ${t('event_seen')} ${[...new Set([clock(event.begin), clock(event.finish)])].join('–')}`;
}

function text(event, zone) {
    const [a, b] = event.bodies.map((name) => displayName(name));
    switch (event.type) {
        case 'conjunction': return [`${GRID_SYMBOLS[event.bodies[0]]}${GRID_SYMBOLS[event.bodies[1]]}`, `${a} – ${b}`, meetingText(event, zone)];
        case 'opposition': return [GRID_SYMBOLS[event.bodies[0]], `${a}: ${t('event_opposition')}`, t('event_opposition_desc')];
        case 'elongation': return [GRID_SYMBOLS[event.bodies[0]], `${a}: ${t('event_elongation')}`, `${fmtNumber(event.angle)}° · ${t(`event_${event.side}`)}`];
        case 'lunar_eclipse': return ['☾', t(`lunar_eclipse_${event.kind}`), event.visible ? t('event_visible') : t('event_not_visible')];
        case 'solar_eclipse': return ['☉', t(`solar_eclipse_${event.kind}`), `${t('event_covered')} ${fmtNumber(event.magnitude * 100, 0)} % · ${t('eclipse_warning')}`];
        case 'shower': return ['✺', event.shower[lang()], `${t('shower_peak')} · ${t('shower_rate')} ~${event.shower.zhr}`];
        default: return [MOON_PHASE_SYMBOLS[event.type] || '☉', t(event.type), ''];
    }
}

export class EventsDialog {
    /** @param {object} o  { place(): {location, date, timeZone}, onPick(event, time) } */
    constructor(o) {
        this.o = o;
        this.dialog = new AppDialog('events-dialog');
        this.phases = false;
    }

    async open() {
        const { location, timeZone } = this.o.place();
        this.timeZone = timeZone;
        const status = statusLine();
        status.textContent = t('loading_events');
        this.dialog.setTitle(t('calendar'));
        this.dialog.setBody(status);
        this.dialog.open();
        try {
            // Always the year from today, whatever time the sky shows.
            const raw = await getJson(`${API_ENDPOINTS.EVENTS}?${query(location)}`);
            const showers = SHOWERS.map((shower) => ({ type: 'shower', shower, bodies: [], time: nextPeak(shower, new Date()).toISOString() }));
            this.events = [...raw.events, ...showers].sort((a, b) => shownAt(a) - shownAt(b));
        } catch (error) {
            console.error('Events failed:', error);
            status.textContent = t('data_failed');
            return;
        }
        this.render();
    }

    render() {
        const box = el('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: this.phases });
        box.addEventListener('change', () => { this.phases = box.checked; this.render(); });
        const nodes = [el('label', { class: 'switch-row' }, el('span', {}, '🌓'), el('span', {}, t('show_moon_phases')), box)];
        let month = null;
        let list = null;
        for (const event of this.events) {
            if (PHASES.has(event.type) && !this.phases) continue;
            const date = new Date(shownAt(event));
            const zone = event.type === 'shower' ? 'UTC' : this.timeZone;
            const name = date.toLocaleDateString(locale(), { month: 'long', year: 'numeric', ...(zone ? { timeZone: zone } : {}) });
            if (name !== month) {
                month = name;
                list = el('ul', { class: 'object-list' });
                nodes.push(el('h3', {}, name), list);
            }
            const [symbol, title, sub] = text(event, zone);
            const when = event.type === 'shower' ? '' : ` ${fmtClock(date.toISOString(), zone)}`;
            list.append(el('li', {}, el('button', {
                type: 'button', class: `object-row two-lines event-row${event.visible === false ? ' below' : ''}`,
                onclick: () => { this.dialog.close(); this.o.onPick(event, date.getTime()); },
            },
            el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, symbol),
            el('span', { class: 'obj-name' }, title, el('small', {}, sub)),
            el('span', { class: 'obj-value' }, `${fmtDate(date, zone, { short: true })}${when}`))));
        }
        nodes.push(el('p', { class: 'dialog-hint' }, t('calendar_hint')));
        this.dialog.setBody(nodes);
    }
}
