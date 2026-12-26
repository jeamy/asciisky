// Lets the night run, and shows any moment of it without asking the server.
import { SkyTransform } from '../astro.js';
import { bodyAt } from './night.js';

/** Seconds of sky per second. */
export const SPEEDS = [
    { rate: 60, label: '1 min/s' },
    { rate: 360, label: '6 min/s' },
    { rate: 1440, label: '24 min/s' }, // a winter night in half a minute
];
const FRAME_MS = 40;

export class Timelapse {
    /** @param {object} o  { onFrame(time, bodies), onStop(time) } */
    constructor(o) {
        this.o = o;
        this.time = null;
        this.rate = SPEEDS.at(-1).rate;
    }

    get playing() {
        return this.time !== null;
    }

    /** The night and the bodies to move in it; asteroids and comets keep their place among the stars. */
    prepare({ night, bodies, sky }) {
        this.night = night;
        this.latitude = sky.latitude;
        this.longitude = sky.longitude;
        this.bodies = Object.entries(bodies).map(([key, body]) => ({
            key, body, fixed: night.bodies[body.name] ? null : sky.toRaDec(body.altitude, body.azimuth),
        }));
    }

    /**
     * From ``date``, or from sunset when the Sun is up, until after sunrise.
     * @param {object} s  { date, night, bodies, sky (SkyTransform) }
     */
    start({ date, night, bodies, sky }) {
        const { sunset, sunrise } = night.twilight;
        const daylight = sunset && (date < sunset - 1800000 || (sunrise && date > sunrise));
        this.time = daylight ? sunset - 1800000 : date;
        this.end = sunrise ? Math.min(night.end, sunrise + 1800000) : night.end;
        if (this.end - this.time < 1800000) this.end = Math.min(night.end, this.time + 14400000);
        this.prepare({ night, bodies, sky });
        this.last = null;
        const step = (now) => {
            if (!this.playing) return;
            this._frame = requestAnimationFrame(step);
            if (this.last !== null && now - this.last < FRAME_MS) return;
            // A pause (tab in the background) must not skip the night.
            this.time += Math.min(200, now - (this.last ?? now)) * this.rate;
            this.last = now;
            if (this.time >= this.end) {
                this.time = this.end;
                this.show(this.time);
                this.stop();
                return;
            }
            this.show(this.time);
        };
        this._frame = requestAnimationFrame(step);
    }

    /** One moment of the prepared night. */
    show(time) {
        const sky = new SkyTransform(time, this.latitude, this.longitude);
        const bodies = {};
        for (const { key, body, fixed } of this.bodies) {
            const at = fixed ? sky.toAltAz(fixed.ra, fixed.dec) : bodyAt(this.night, body.name, time);
            if (at) bodies[key] = { ...body, ...at };
        }
        this.o.onFrame(time, bodies);
    }

    stop() {
        if (!this.playing) return;
        cancelAnimationFrame(this._frame);
        const { time } = this;
        this.time = null;
        this.o.onStop(time);
    }
}
