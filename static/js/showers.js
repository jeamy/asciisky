// The larger meteor showers (IMO Working List): radiant at the maximum
// (J2000, degrees), activity as [month, day], zenithal hourly rate.
export const SHOWERS = [
    { id: 'QUA', de: 'Quadrantiden', en: 'Quadrantids', ra: 230, dec: 49, from: [12, 28], peak: [1, 4], to: [1, 12], zhr: 110 },
    { id: 'LYR', de: 'Lyriden', en: 'Lyrids', ra: 271, dec: 34, from: [4, 14], peak: [4, 22], to: [4, 30], zhr: 18 },
    { id: 'ETA', de: 'Eta-Aquariiden', en: 'Eta Aquariids', ra: 338, dec: -1, from: [4, 19], peak: [5, 6], to: [5, 28], zhr: 50 },
    { id: 'SDA', de: 'Südliche Delta-Aquariiden', en: 'Southern Delta Aquariids', ra: 340, dec: -16, from: [7, 12], peak: [7, 31], to: [8, 23], zhr: 25 },
    { id: 'PER', de: 'Perseiden', en: 'Perseids', ra: 48, dec: 58, from: [7, 17], peak: [8, 13], to: [8, 24], zhr: 100 },
    { id: 'DRA', de: 'Draconiden', en: 'Draconids', ra: 262, dec: 54, from: [10, 6], peak: [10, 8], to: [10, 10], zhr: 5 },
    { id: 'ORI', de: 'Orioniden', en: 'Orionids', ra: 95, dec: 16, from: [10, 2], peak: [10, 21], to: [11, 7], zhr: 20 },
    { id: 'STA', de: 'Südliche Tauriden', en: 'Southern Taurids', ra: 52, dec: 13, from: [9, 20], peak: [11, 5], to: [11, 20], zhr: 7 },
    { id: 'NTA', de: 'Nördliche Tauriden', en: 'Northern Taurids', ra: 58, dec: 22, from: [10, 20], peak: [11, 12], to: [12, 10], zhr: 5 },
    { id: 'LEO', de: 'Leoniden', en: 'Leonids', ra: 152, dec: 22, from: [11, 6], peak: [11, 17], to: [11, 30], zhr: 10 },
    { id: 'GEM', de: 'Geminiden', en: 'Geminids', ra: 112, dec: 33, from: [12, 4], peak: [12, 14], to: [12, 20], zhr: 150 },
    { id: 'URS', de: 'Ursiden', en: 'Ursids', ra: 217, dec: 76, from: [12, 17], peak: [12, 22], to: [12, 26], zhr: 10 },
];

const key = ([month, day]) => month * 100 + day;

/** Showers active at ``date`` (UTC day). */
export function activeShowers(date) {
    const today = key([date.getUTCMonth() + 1, date.getUTCDate()]);
    return SHOWERS.filter((s) => {
        const [from, to] = [key(s.from), key(s.to)];
        return from <= to ? today >= from && today <= to : today >= from || today <= to;
    });
}

/** The next maximum of a shower from ``date`` on (midnight UTC). */
export function nextPeak(shower, date) {
    const [month, day] = shower.peak;
    const year = date.getUTCFullYear();
    const t = Date.UTC(year, month - 1, day);
    return new Date(t >= date.getTime() - 86400000 ? t : Date.UTC(year + 1, month - 1, day));
}
