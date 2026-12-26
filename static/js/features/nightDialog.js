// "Tonight": darkness, clouds, Moon, planets, showers and the best deep-sky objects.
import { PLANETS } from '../constants.js';
import { t } from '../i18n.js';
import { SkyTransform } from '../astro.js';
import { DSO_GLYPHS, dsoTitle, lang } from '../skyLayers.js';
import { GRID_SYMBOLS, MOON_PHASE_SYMBOLS } from '../constants.js';
import { activeShowers } from '../showers.js';
import { el } from '../ui/dom.js';
import { AppDialog, statusLine } from '../ui/dialog.js';
import { displayName, fmtClock, fmtDate, fmtDegrees, fmtNumber } from '../ui/format.js';
import { bestTime, bodyAt, darkSpan, loadNight } from './night.js';
import { loadWeather } from './weather.js';

const clock = (time, tz) => fmtClock(new Date(time).toISOString(), tz);
const DEEP_SKY_COUNT = 8;

/** The most rewarding deep-sky objects of the dark hours: high and bright. */
export function bestDeepSky(catalog, dark, location, count = DEEP_SKY_COUNT) {
    const steps = [];
    for (let time = dark.from; time <= dark.to; time += 1800000) steps.push(new SkyTransform(time, location.latitude, location.longitude));
    return catalog.deepsky
        .filter((o) => o.en && (o.mag ?? 99) <= 8.5)
        .map((o) => {
            let best = null;
            for (const sky of steps) {
                const { altitude } = sky.toAltAz(o.ra, o.dec);
                if (!best || altitude > best.altitude) best = { altitude, time: sky.time };
            }
            return { o, ...best };
        })
        .filter((x) => x.altitude > 25)
        .sort((a, b) => (b.altitude / 12 - b.o.mag) - (a.altitude / 12 - a.o.mag))
        .slice(0, count);
}

export class NightDialog {
    /** @param {object} o  { place(): {location, date, timeZone}, catalog(), onPick(kind, obj, time) } */
    constructor(o) {
        this.o = o;
        this.dialog = new AppDialog('night-dialog');
    }

    async open() {
        const { location, date, timeZone: tz } = this.o.place();
        const status = statusLine();
        status.textContent = t('loading');
        this.dialog.setTitle(t('tonight'));
        this.dialog.setBody(status);
        this.dialog.open();
        let night;
        try {
            night = await loadNight(location, date);
        } catch (error) {
            console.error('Night failed:', error);
            status.textContent = t('data_failed');
            return;
        }
        if (!this.dialog.isOpen) return;
        const dark = darkSpan(night);
        this.dialog.setTitle(`${t('night_of')} ${fmtDate(new Date(night.start), tz)}`);
        const weather = el('section', {}, el('h3', {}, t('clouds')), el('p', { class: 'muted' }, t('loading')));
        this.dialog.setBody(
            this._darkness(night, dark, tz), weather, this._bodies(night, dark, tz),
            this._showers(night, dark, location, tz), this._deepSky(dark, location, tz));
        this._weather(weather, location, dark || { from: night.start, to: night.end }, tz);
    }

    _row(symbol, title, sub, value, onclick) {
        return el('li', {}, el('button', { type: 'button', class: 'object-row two-lines', onclick },
            el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, symbol),
            el('span', { class: 'obj-name' }, title, sub ? el('small', {}, sub) : null),
            el('span', { class: 'obj-value' }, value)));
    }

    _darkness(night, dark, tz) {
        const tw = night.twilight;
        const facts = [];
        if (tw.sunset) facts.push([t('sunset'), clock(tw.sunset, tz)]);
        if (dark) facts.push([t(dark.quality === 'astronomical' ? 'really_dark' : 'darkest_hours'), `${clock(dark.from, tz)} – ${clock(dark.to, tz)}`]);
        else facts.push(['', t('no_night')]);
        if (tw.sunrise) facts.push([t('sunrise'), clock(tw.sunrise, tz)]);
        const moon = night.bodies.moon;
        facts.push([t('moon'), `${MOON_PHASE_SYMBOLS[night.moon.phase_name] || ''} ${t(night.moon.phase_name)} · ${fmtNumber(night.moon.illuminated * 100, 0)} %`]);
        if (moon.rise) facts.push([t('moonrise'), fmtClock(moon.rise, tz)]);
        if (moon.set) facts.push([t('moonset'), fmtClock(moon.set, tz)]);
        const free = dark && this._moonless(night, dark);
        if (dark) facts.push([t('moonless'), free ? `${clock(free.from, tz)} – ${clock(free.to, tz)}` : t('moon_all_night')]);
        return el('section', {}, el('dl', { class: 'detail-list' }, facts.map(([k, v]) => [el('dt', {}, k), el('dd', {}, v)])));
    }

    /** The longest part of the dark hours without the Moon. */
    _moonless(night, dark) {
        let best = null;
        let from = null;
        for (let time = dark.from; time <= dark.to + 1; time += 600000) {
            const up = bodyAt(night, 'moon', Math.min(time, night.end))?.altitude > 0;
            if (!up) from ??= time;
            if (from != null && (up || time + 600000 > dark.to)) {
                const to = up ? time : dark.to;
                if (to - from > 1200000 && (!best || to - from > best.to - best.from)) best = { from, to };
                from = null;
            }
        }
        return best;
    }

    async _weather(section, location, span, tz) {
        const title = el('h3', {}, t('clouds'));
        try {
            const hours = await loadWeather(location, span.from, span.to);
            if (!hours?.length) {
                section.replaceChildren(title, el('p', { class: 'muted' }, t('no_forecast')));
                return;
            }
            const clear = hours.filter((h) => h.cloud <= 30).length;
            const verdict = clear >= hours.length * 0.7 ? 'sky_clear' : clear ? 'sky_partly' : 'sky_cloudy';
            section.replaceChildren(title, el('p', {}, t(verdict)),
                el('ol', { class: 'cloud-chart' }, hours.map((h) => el('li', { title: `${clock(h.time, tz)}: ${h.cloud} %` },
                    el('span', { class: 'cloud-value' }, String(Math.round(h.cloud))),
                    el('span', { class: 'cloud-bar', 'aria-hidden': 'true' }, el('span', { style: `height:${Math.max(3, h.cloud)}%` })),
                    el('span', {}, clock(h.time, tz).slice(0, 2)),
                    el('span', { class: 'muted' }, `${Math.round(h.temperature)}°`)))),
                el('p', { class: 'dialog-hint' }, t('weather_source'), ' ', el('a', { href: 'https://open-meteo.com/', target: '_blank', rel: 'noopener' }, 'Open-Meteo')));
        } catch (error) {
            console.error('Weather failed:', error);
            section.replaceChildren(title, el('p', { class: 'muted' }, t('data_failed')));
        }
    }

    _bodies(night, dark, tz) {
        const span = dark || { from: night.start, to: night.end };
        const rows = ['moon', ...PLANETS].map((name) => {
            // Mercury and Venus show in the twilight: count from sunset to sunrise.
            const [from, to] = [night.twilight.sunset && name !== 'uranus' && name !== 'neptune' ? night.twilight.sunset + 1200000 : span.from,
                night.twilight.sunrise && name !== 'uranus' && name !== 'neptune' ? night.twilight.sunrise - 1200000 : span.to];
            const best = bestTime((time) => bodyAt(night, name, time)?.altitude, from, to);
            return { name, best, magnitude: night.bodies[name].magnitude };
        }).filter((x) => x.best && x.best.altitude > 5);
        return el('section', {}, el('h3', {}, t('moon_and_planets')), rows.length
            ? el('ul', { class: 'object-list' }, rows.map((x) => this._row(GRID_SYMBOLS[x.name], displayName(x.name),
                `${t('best_time')} ${clock(x.best.time, tz)} · ${fmtNumber(x.magnitude)} mag`, fmtDegrees(x.best.altitude, 0),
                () => this._pick('body', x.name, x.best.time))))
            : el('p', { class: 'muted' }, t('none_above_horizon')));
    }

    _showers(night, dark, location, tz) {
        const span = dark || { from: night.start, to: night.end };
        const rows = activeShowers(new Date(night.start + 43200000)).map((s) => ({
            s, best: bestTime((time) => new SkyTransform(time, location.latitude, location.longitude).toAltAz(s.ra, s.dec).altitude, span.from, span.to, 1800000),
        })).filter((x) => x.best?.altitude > 5);
        if (!rows.length) return [];
        return el('section', {}, el('h3', {}, t('meteor_showers')), el('ul', { class: 'object-list' }, rows.map(({ s, best }) => this._row('✺', s[lang()],
            `${t('shower_peak')} ${fmtDate(new Date(Date.UTC(2024, s.peak[0] - 1, s.peak[1])), 'UTC', { short: true })} · ${t('shower_rate')} ~${s.zhr}`, clock(best.time, tz), () => this._pick('radiant', s, best.time)))));
    }

    _deepSky(dark, location, tz) {
        const catalog = this.o.catalog();
        if (!catalog || !dark) return [];
        return el('section', {}, el('h3', {}, t('best_deepsky')), el('ul', { class: 'object-list' },
            bestDeepSky(catalog, dark, location).map((x) => this._row(DSO_GLYPHS[x.o.type], dsoTitle(x.o),
                `${t(`dso_${x.o.type}`)} · ${t('best_time')} ${clock(x.time, tz)}`, fmtDegrees(x.altitude, 0), () => this._pick('dso', x.o, x.time)))));
    }

    _pick(kind, obj, time) {
        this.dialog.close();
        this.o.onPick(kind, obj, time);
    }
}
