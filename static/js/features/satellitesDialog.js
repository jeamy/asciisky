// Visible passes of the ISS and other bright satellites, from /api/satellites.
import { API_ENDPOINTS } from '../constants.js';
import { t } from '../i18n.js';
import { getJson, query } from '../skyData.js';
import { el } from '../ui/dom.js';
import { AppDialog, statusLine } from '../ui/dialog.js';
import { compassPoint, fmtClock, fmtDate, fmtDegrees } from '../ui/format.js';

const near = (track, seconds) => track.reduce((a, b) => (Math.abs(b[0] - seconds) < Math.abs(a[0] - seconds) ? b : a));

/** A pass as the track the sky view draws. */
export function passTrack(pass, timeZone) {
    const rise = Date.parse(pass.rise);
    const mark = (iso) => {
        const [, altitude, azimuth] = near(pass.track, (Date.parse(iso) - rise) / 1000);
        return { altitude, azimuth, label: fmtClock(iso, timeZone).slice(0, 5) };
    };
    return {
        name: pass.name,
        end: rise + pass.track.at(-1)[0] * 1000,
        points: pass.track.map(([s, altitude, azimuth, lit]) => ({ time: rise + s * 1000, altitude, azimuth, lit: !!lit })),
        marks: [pass.start, pass.end].map(mark),
    };
}

export class SatellitesDialog {
    /** @param {object} o  { place(): {location, timeZone}, onPick(pass) } */
    constructor(o) {
        this.o = o;
        this.dialog = new AppDialog('satellites-dialog');
    }

    async open() {
        const { location, timeZone: tz } = this.o.place();
        const status = statusLine();
        status.textContent = t('loading_passes');
        this.dialog.setTitle(t('satellites'));
        this.dialog.setBody(status);
        this.dialog.open();
        let data;
        try {
            data = await getJson(`${API_ENDPOINTS.SATELLITES}?${query(location)}`);
        } catch (error) {
            console.error('Satellites failed:', error);
            status.textContent = t('data_failed');
            return;
        }
        const now = Date.now();
        const passes = data.passes.filter((p) => Date.parse(p.end) > now);
        const nodes = [];
        let day = null;
        let list = null;
        for (const pass of passes) {
            const name = fmtDate(new Date(pass.start), tz, { weekday: true });
            if (name !== day) {
                day = name;
                list = el('ul', { class: 'object-list' });
                nodes.push(el('h3', {}, name), list);
            }
            const rise = Date.parse(pass.rise);
            const from = near(pass.track, (Date.parse(pass.start) - rise) / 1000)[2];
            const to = near(pass.track, (Date.parse(pass.end) - rise) / 1000)[2];
            const clock = (iso) => fmtClock(iso, tz).slice(0, 5);
            list.append(el('li', {}, el('button', { type: 'button', class: 'object-row two-lines', onclick: () => { this.dialog.close(); this.o.onPick(pass); } },
                el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, '◆'),
                el('span', { class: 'obj-name' }, `${pass.name} · ${clock(pass.start)}–${clock(pass.end)}`, el('small', {}, `${compassPoint(from)} → ${compassPoint(to)}`)),
                el('span', { class: 'obj-value', title: t('max_altitude') }, `↑${fmtDegrees(pass.max_altitude, 0)}`))));
        }
        if (!passes.length) nodes.push(el('p', {}, t('no_passes')));
        if (data.unavailable.length) nodes.push(el('p', { class: 'muted' }, `${t('orbits_missing')}: ${data.unavailable.join(', ')}`));
        nodes.push(el('p', { class: 'dialog-hint' }, t('satellites_hint')));
        this.dialog.setBody(nodes);
    }
}
