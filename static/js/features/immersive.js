// Full screen: only the sky, floating controls and the time panel.  Where the
// browser has no full screen for pages (iPhone), the sky still fills the page.
import { t } from '../i18n.js';
import { el } from '../ui/dom.js';
import { fmtClock } from '../ui/format.js';
import { SPEEDS } from './timelapse.js';

const IDLE_MS = 4500;
const MINUTE = 60000;

export class Immersive {
    /**
     * @param {object} o  { timeBar, sky (elements), onScrub(time), onScrubEnd(time), onSpeed(rate), onChange(active) }
     */
    constructor(o) {
        this.o = o;
        this.active = false;
        this.home = { parent: o.timeBar.parentNode, next: o.timeBar.nextSibling };
        this.slider = el('input', { type: 'range', class: 'time-slider', min: 0, max: 1440, step: 1, disabled: true });
        this.slider.addEventListener('input', () => { this.scrubbing = true; o.onScrub(this._time()); });
        this.slider.addEventListener('change', () => { this.scrubbing = false; o.onScrubEnd(this._time()); });
        this.scale = el('div', { class: 'time-scale', 'aria-hidden': 'true' });
        this.speeds = el('div', { class: 'segmented', role: 'group' });
        this.panel = el('section', { class: 'time-panel', hidden: true }, this.slider, this.scale, el('div', { class: 'time-panel-row' }, this.speeds));
        document.body.append(this.panel);
        this.speed = SPEEDS.at(-1).rate;
        for (const type of ['pointermove', 'pointerdown', 'keydown', 'wheel']) {
            document.addEventListener(type, () => this._wake(), { passive: true, capture: true });
        }
        document.addEventListener('fullscreenchange', () => {
            if (!document.fullscreenElement && this.active && this.native) this.leave();
        });
    }

    toggle() {
        if (this.active) this.leave();
        else this.enter();
    }

    async enter() {
        this.active = true;
        document.body.classList.add('is-immersive');
        this.panel.querySelector('.time-panel-row').prepend(this.o.timeBar);
        this.panel.hidden = false;
        this.render();
        this._wake();
        this.o.onChange(true);
        try {
            // The whole page, so that dialogs stay usable.
            await document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
            this.native = !!document.fullscreenElement;
        } catch (_) {
            this.native = false;
        }
    }

    leave() {
        this.active = false;
        clearTimeout(this._idle);
        document.body.classList.remove('is-immersive', 'is-idle');
        this.panel.hidden = true;
        this.home.parent.insertBefore(this.o.timeBar, this.home.next);
        if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
        this.native = false;
        this.o.onChange(false);
    }

    /** Controls fade out while nothing moves; a focused one keeps them. */
    _wake() {
        if (!this.active) return;
        document.body.classList.remove('is-idle');
        clearTimeout(this._idle);
        this._idle = setTimeout(() => {
            const busy = this.scrubbing || document.querySelector('dialog[open]') || this.panel.matches(':focus-within:has(:focus-visible)');
            if (busy) this._wake();
            else document.body.classList.add('is-idle');
        }, IDLE_MS);
    }

    _time() {
        return this.night.start + Number(this.slider.value) * MINUTE;
    }

    /** The day of the slider, noon to noon, with its twilight behind it. */
    setNight(night, timeZone) {
        this.night = night;
        this.slider.disabled = false;
        this.timeZone = timeZone;
        const minutes = Math.round((night.end - night.start) / MINUTE);
        this.slider.max = minutes;
        const at = (time) => `${(((time - night.start) / (night.end - night.start)) * 100).toFixed(1)}%`;
        const tw = night.twilight;
        const levels = [['sunset', 'day', 'civil'], ['civil_dusk', 'civil', 'naut'], ['nautical_dusk', 'naut', 'astro'], ['astronomical_dusk', 'astro', 'night'],
            ['astronomical_dawn', 'night', 'astro'], ['nautical_dawn', 'astro', 'naut'], ['civil_dawn', 'naut', 'civil'], ['sunrise', 'civil', 'day']];
        const stops = [];
        for (const [key, before, after] of levels) {
            if (tw[key]) stops.push(`var(--time-${before}) ${at(tw[key])}`, `var(--time-${after}) ${at(tw[key])}`);
        }
        if (stops.length) this.panel.style.setProperty('--time-track', `linear-gradient(90deg, ${stops.join(', ')})`);
        else this.panel.style.setProperty('--time-track', `var(--time-${night.darkest === 4 ? 'day' : 'night'})`);
        this.scale.replaceChildren(...[0, 1, 2, 3, 4].map((i) => el('span', {},
            fmtClock(new Date(night.start + (i * (night.end - night.start)) / 4).toISOString(), timeZone).slice(0, 5))));
    }

    setTime(time) {
        if (!this.active || this.scrubbing || !this.night) return;
        this.slider.value = Math.round((time - this.night.start) / MINUTE);
        this.slider.setAttribute('aria-valuetext', fmtClock(new Date(time).toISOString(), this.timeZone));
    }

    render() {
        this.panel.setAttribute('aria-label', t('time_panel'));
        this.slider.setAttribute('aria-label', t('time_of_day'));
        this.speeds.setAttribute('aria-label', t('timelapse_speed'));
        this.speeds.replaceChildren(...SPEEDS.map(({ rate, label }) => el('button', {
            type: 'button', class: 'seg-btn', 'aria-pressed': String(rate === this.speed), title: t('timelapse_speed'),
            onclick: () => { this.speed = rate; this.o.onSpeed(rate); this.render(); },
        }, label)));
    }
}
