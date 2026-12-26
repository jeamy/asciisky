// Live compass: the sky view follows where the back of the phone points.
import { wrap180, wrap360 } from '../astro.js';

const RAD = Math.PI / 180;

/** Direction of the phone's back from the device angles (alpha counted from north). */
export function lookDirection(alpha, beta, gamma) {
    const [sa, ca, sb, cb, sg, cg] = [alpha, beta, gamma].flatMap((d) => [Math.sin(d * RAD), Math.cos(d * RAD)]);
    const east = -(ca * sg + sa * sb * cg);
    const north = -(sa * sg - ca * sb * cg);
    const up = -(cb * cg);
    return { altitude: Math.asin(Math.max(-1, Math.min(1, up))) / RAD, azimuth: wrap360(Math.atan2(east, north) / RAD) };
}

export const compassAvailable = () => 'DeviceOrientationEvent' in window && matchMedia('(pointer: coarse)').matches;

export class LiveCompass {
    /** @param {object} o  { onMove({altitude, azimuth}), onStop(reason) } */
    constructor(o) {
        this.o = o;
        this.active = false;
        this._onEvent = (e) => this._event(e);
    }

    /** Must be called from a tap: iOS then asks for permission. */
    async start() {
        const ask = window.DeviceOrientationEvent?.requestPermission;
        if (typeof ask === 'function') {
            let answer = 'denied';
            try { answer = await ask.call(window.DeviceOrientationEvent); } catch (_) { /* counts as denied */ }
            if (answer !== 'granted') {
                this.o.onStop('compass_denied');
                return;
            }
        }
        this.active = true;
        this.smooth = null;
        this.offset = null;
        // Android tells the angle from north in its own event, iOS as webkitCompassHeading.
        this.event = 'ondeviceorientationabsolute' in window ? 'deviceorientationabsolute' : 'deviceorientation';
        window.addEventListener(this.event, this._onEvent);
        this._timer = setTimeout(() => { if (!this.smooth) this.stop('compass_missing'); }, 3000);
    }

    stop(reason = null) {
        if (!this.active) return;
        this.active = false;
        clearTimeout(this._timer);
        window.removeEventListener(this.event, this._onEvent);
        this.o.onStop(reason);
    }

    _event(e) {
        if (e.beta == null || e.gamma == null) return;
        let alpha = e.alpha;
        if (typeof e.webkitCompassHeading === 'number') {
            // iOS: alpha starts anywhere; the heading (of the upper edge) ties it
            // to north, reliable only while the phone is not held upright.
            if (this.offset === null || Math.abs(e.beta) < 50) this.offset = wrap360(360 - e.webkitCompassHeading - e.alpha);
            alpha = e.alpha + this.offset;
        } else if (!e.absolute) {
            return;
        }
        if (alpha == null) return;
        const to = lookDirection(alpha, e.beta, e.gamma);
        const s = this.smooth;
        this.smooth = s ? {
            altitude: s.altitude + (to.altitude - s.altitude) * 0.15,
            azimuth: wrap360(s.azimuth + wrap180(to.azimuth - s.azimuth) * 0.15),
        } : to;
        this.o.onMove(this.smooth);
    }
}
