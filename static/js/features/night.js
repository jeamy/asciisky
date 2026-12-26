// The night around a time, from /api/night: twilight, Moon, tracks of the bodies.
import { API_ENDPOINTS } from '../constants.js';
import { getJson, query } from '../skyData.js';
import { wrap180, wrap360 } from '../astro.js';

let cached = null; // { key, night }

/** The night of ``date`` at ``location``; asked once per night. */
export async function loadNight(location, date) {
    const place = `${location.latitude}|${location.longitude}`;
    if (cached?.place === place && date >= cached.night.start && date < cached.night.end) return cached.night;
    const raw = await getJson(`${API_ENDPOINTS.NIGHT}?${query(location, new Date(date).toISOString())}`);
    const night = {
        ...raw,
        start: Date.parse(raw.start),
        end: Date.parse(raw.end),
        step: raw.step_minutes * 60000,
        twilight: Object.fromEntries(Object.entries(raw.twilight).map(([k, v]) => [k, Date.parse(v)])),
    };
    cached = { place, night };
    return night;
}

/** Altitude and azimuth of a body from its track, or null outside the night. */
export function bodyAt(night, name, time) {
    const track = night?.bodies[name];
    if (!track) return null;
    const pos = (time - night.start) / night.step;
    if (pos < 0 || pos > track.altitude.length - 1) return null;
    const i = Math.min(track.altitude.length - 2, Math.floor(pos));
    const f = pos - i;
    return {
        altitude: track.altitude[i] + (track.altitude[i + 1] - track.altitude[i]) * f,
        azimuth: wrap360(track.azimuth[i] + wrap180(track.azimuth[i + 1] - track.azimuth[i]) * f),
    };
}

/**
 * The hours for observing: astronomical darkness, or the darkest twilight
 * there is (summer nights), or null when the Sun stays up.
 */
export function darkSpan(night) {
    const t = night.twilight;
    for (const [quality, from, to] of [['astronomical', 'astronomical_dusk', 'astronomical_dawn'], ['nautical', 'nautical_dusk', 'nautical_dawn'], ['civil', 'civil_dusk', 'civil_dawn'], ['day', 'sunset', 'sunrise']]) {
        if (t[from] && t[to]) return { quality, from: t[from], to: t[to] };
    }
    return night.darkest <= 1 ? { quality: 'astronomical', from: night.start, to: night.end } : null;
}

/** When ``altitudeAt(ms)`` is highest within a span: { time, altitude }. */
export function bestTime(altitudeAt, from, to, step = 600000) {
    let best = null;
    for (let time = from; time <= to; time += step) {
        const altitude = altitudeAt(time);
        if (altitude != null && (!best || altitude > best.altitude)) best = { time, altitude };
    }
    return best;
}
