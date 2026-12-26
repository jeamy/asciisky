// Astronomy for the browser: fixed objects (stars, deep sky, radiants) from
// J2000 coordinates to the horizon, and back.  Good to a few hundredths of a
// degree, without refraction like the server's positions.  Pure functions.

const RAD = Math.PI / 180;
const DEG = 180 / Math.PI;
const J2000 = 2451545.0;
export const SIDEREAL_RATE = 1.00273790935; // sidereal per solar time

export const wrap360 = (deg) => ((deg % 360) + 360) % 360;
export const wrap180 = (deg) => wrap360(deg + 180) - 180;

const ms = (date) => (date instanceof Date ? date.getTime() : date);
export const julianDay = (date) => ms(date) / 86400000 + 2440587.5;

/** Greenwich mean sidereal time in degrees. */
export function siderealTime(date) {
    const d = julianDay(date) - J2000;
    const T = d / 36525;
    return wrap360(280.46061837 + 360.98564736629 * d + 0.000387933 * T * T);
}

export function unitVector(ra, dec) {
    const c = Math.cos(dec * RAD);
    return [c * Math.cos(ra * RAD), c * Math.sin(ra * RAD), Math.sin(dec * RAD)];
}

/** Row-major rotation from J2000 to the mean equator and equinox of date (IAU 1976). */
function precession(date) {
    const T = (julianDay(date) - J2000) / 36525;
    const sec = RAD / 3600;
    const zeta = (2306.2181 * T + 0.30188 * T * T) * sec;
    const z = (2306.2181 * T + 1.09468 * T * T) * sec;
    const theta = (2004.3109 * T - 0.42665 * T * T) * sec;
    const [cx, sx, cz, sz, ct, st] = [Math.cos(zeta), Math.sin(zeta), Math.cos(z), Math.sin(z), Math.cos(theta), Math.sin(theta)];
    return [
        cx * ct * cz - sx * sz, -sx * ct * cz - cx * sz, -st * cz,
        cx * ct * sz + sx * cz, -sx * ct * sz + cx * cz, -st * sz,
        cx * st, -sx * st, ct,
    ];
}

function multiply(a, b) {
    const out = new Array(9);
    for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
    return out;
}

/** The sky over one place at one time: J2000 vectors <-> altitude and azimuth. */
export class SkyTransform {
    constructor(date, latitude, longitude) {
        this.time = ms(date);
        this.latitude = latitude;
        this.longitude = longitude;
        const lst = (siderealTime(date) + longitude) * RAD;
        const [sl, cl] = [Math.sin(lst), Math.cos(lst)];
        const [sp, cp] = [Math.sin(latitude * RAD), Math.cos(latitude * RAD)];
        this.precession = precession(date);
        // Rows: north, east, up.
        this.m = multiply([-sp * cl, -sp * sl, cp, -sl, cl, 0, cp * cl, cp * sl, sp], this.precession);
    }

    /** Altitude and azimuth of a J2000 unit vector. */
    vectorToAltAz(x, y, z) {
        const m = this.m;
        const north = m[0] * x + m[1] * y + m[2] * z;
        const east = m[3] * x + m[4] * y + m[5] * z;
        const up = m[6] * x + m[7] * y + m[8] * z;
        return { altitude: Math.asin(Math.max(-1, Math.min(1, up))) * DEG, azimuth: wrap360(Math.atan2(east, north) * DEG) };
    }

    toAltAz(ra, dec) {
        return this.vectorToAltAz(...unitVector(ra, dec));
    }

    /** J2000 right ascension and declination of a direction. */
    toRaDec(altitude, azimuth) {
        const m = this.m;
        const c = Math.cos(altitude * RAD);
        const [n, e, u] = [c * Math.cos(azimuth * RAD), c * Math.sin(azimuth * RAD), Math.sin(altitude * RAD)];
        const x = m[0] * n + m[3] * e + m[6] * u;
        const y = m[1] * n + m[4] * e + m[7] * u;
        const z = m[2] * n + m[5] * e + m[8] * u;
        return { ra: wrap360(Math.atan2(y, x) * DEG), dec: Math.asin(Math.max(-1, Math.min(1, z))) * DEG };
    }
}

/** Rise, upper transit and set of a fixed object around ``date`` (ms), the transit nearest to it. */
export function riseTransitSet(ra, dec, date, latitude, longitude, horizon = -0.5667) {
    const p = precession(date);
    const v = unitVector(ra, dec);
    const [x, y, z] = [0, 1, 2].map((r) => p[r * 3] * v[0] + p[r * 3 + 1] * v[1] + p[r * 3 + 2] * v[2]);
    const raNow = Math.atan2(y, x) * DEG;
    const decNow = Math.asin(z);
    const perDegree = 86400000 / 360 / SIDEREAL_RATE;
    const transit = ms(date) + wrap180(raNow - siderealTime(date) - longitude) * perDegree;
    const phi = latitude * RAD;
    const cosH = (Math.sin(horizon * RAD) - Math.sin(phi) * Math.sin(decNow)) / (Math.cos(phi) * Math.cos(decNow));
    const maxAltitude = 90 - Math.abs(latitude - decNow * DEG);
    if (cosH <= -1) return { transit, maxAltitude, always: true };
    if (cosH >= 1) return { transit, maxAltitude, never: true };
    const half = Math.acos(cosH) * DEG * perDegree;
    return { transit, maxAltitude, rise: transit - half, set: transit + half };
}

/** J2000 obliquity of the ecliptic. */
const OBLIQUITY = 23.43928;

/** A point of the ecliptic (longitude in degrees) as J2000 right ascension and declination. */
export function eclipticPoint(lon) {
    const l = lon * RAD;
    const e = OBLIQUITY * RAD;
    return { ra: wrap360(Math.atan2(Math.sin(l) * Math.cos(e), Math.cos(l)) * DEG), dec: Math.asin(Math.sin(l) * Math.sin(e)) * DEG };
}

/**
 * Galilean moons after Meeus, Astronomical Algorithms, chapter 44 (low
 * accuracy).  x: Jupiter radii west (+) or east (-) of the planet, y: north
 * (+); ``behind`` tells the far half of the orbit.
 */
export function jupiterMoons(date) {
    const sin = (d) => Math.sin(d * RAD);
    const cos = (d) => Math.cos(d * RAD);
    const d = julianDay(date) - J2000;
    const V = 172.74 + 0.00111588 * d;
    const M = 357.529 + 0.9856003 * d;
    const N = 20.020 + 0.0830853 * d + 0.329 * sin(V);
    const J = 66.115 + 0.9025179 * d - 0.329 * sin(V);
    const A = 1.915 * sin(M) + 0.020 * sin(2 * M);
    const B = 5.555 * sin(N) + 0.168 * sin(2 * N);
    const K = J + A - B;
    const R = 1.00014 - 0.01671 * cos(M) - 0.00014 * cos(2 * M);
    const r = 5.20872 - 0.25208 * cos(N) - 0.00611 * cos(2 * N);
    const delta = Math.sqrt(r * r + R * R - 2 * r * R * cos(K));
    const psi = Math.asin((R / delta) * sin(K)) * DEG;
    const lambda = 34.35 + 0.083091 * d + 0.329 * sin(V) + B;
    const DS = 3.12 * sin(lambda + 42.8);
    const DE = DS - 2.22 * sin(psi) * cos(lambda + 22) - 1.30 * ((r - delta) / delta) * sin(lambda - 100.5);
    const t = d - delta / 173;
    let u1 = 163.8069 + 203.4058646 * t + psi - B;
    let u2 = 358.4140 + 101.2916335 * t + psi - B;
    let u3 = 5.7176 + 50.2345180 * t + psi - B;
    let u4 = 224.8092 + 21.4879800 * t + psi - B;
    const G = 331.18 + 50.310482 * t;
    const H = 87.45 + 21.569231 * t;
    const [d12, d23] = [2 * (u1 - u2), 2 * (u2 - u3)];
    u1 += 0.473 * sin(d12);
    u2 += 1.065 * sin(d23);
    u3 += 0.165 * sin(G);
    u4 += 0.843 * sin(H);
    const moons = [
        ['Io', u1, 5.9057 - 0.0244 * cos(d12)],
        ['Europa', u2, 9.3966 - 0.0882 * cos(d23)],
        ['Ganymed', u3, 14.9883 - 0.0216 * cos(G)],
        ['Kallisto', u4, 26.3627 - 0.1939 * cos(H)],
    ];
    return moons.map(([name, u, radius]) => ({
        name, x: radius * sin(u), y: -radius * cos(u) * sin(DE), behind: cos(u) < 0,
    }));
}
