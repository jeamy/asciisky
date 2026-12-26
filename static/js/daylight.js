// Sky colours for the "twilight" theme: from the Sun's altitude to a colour
// overhead and one at the horizon.  Pure, so the contrast can be tested.

// [Sun's altitude, overhead, horizon].  Even by day dark enough for the light
// text of the theme (4.5:1, see test_twilight_sky_stays_readable).
export const DAYLIGHT_STOPS = [
    [-18, '#03050f', '#060a1c'], // night
    [-12, '#070c24', '#10204a'], // end of nautical twilight
    [-6, '#0f1f4d', '#4a2a5c'],  // end of civil twilight
    [0, '#1f3a78', '#9c4a22'],   // sunrise, sunset
    [6, '#1f4f94', '#74563a'],   // golden hour
    [15, '#1f5a9a', '#2a6098'],  // day
];

const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

function mix(a, b, f) {
    const [x, y] = [channels(a), channels(b)];
    return `#${x.map((v, i) => Math.round(v + (y[i] - v) * f).toString(16).padStart(2, '0')).join('')}`;
}

/** Colours of the sky; without a Sun (nothing loaded yet) it is night. */
export function daylightColors(sunAltitude) {
    const stops = DAYLIGHT_STOPS;
    const alt = Number.isFinite(sunAltitude) ? sunAltitude : -90;
    if (alt <= stops[0][0]) return { top: stops[0][1], low: stops[0][2] };
    for (let i = 1; i < stops.length; i++) {
        const [a1, top1, low1] = stops[i];
        if (alt > a1) continue;
        const [a0, top0, low0] = stops[i - 1];
        const f = (alt - a0) / (a1 - a0);
        return { top: mix(top0, top1, f), low: mix(low0, low1, f) };
    }
    const last = stops[stops.length - 1];
    return { top: last[1], low: last[2] };
}
