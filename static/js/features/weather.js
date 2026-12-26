// Cloud cover for the night from Open-Meteo (asked by the browser, like the elevation).
import { API_ENDPOINTS } from '../constants.js';

const DAY = 86400000;

/** Hours of the night as { time, cloud, temperature, rain }, or null when there is no forecast that far. */
export async function loadWeather(location, from, to) {
    if (from > Date.now() + 14 * DAY || to < Date.now() - DAY) return null;
    const day = (time) => new Date(time).toISOString().slice(0, 10);
    const params = new URLSearchParams({
        latitude: String(location.latitude), longitude: String(location.longitude),
        hourly: 'cloud_cover,temperature_2m,precipitation_probability', timeformat: 'unixtime', timezone: 'GMT',
        start_date: day(from), end_date: day(to),
    });
    const resp = await fetch(`${API_ENDPOINTS.WEATHER}?${params}`);
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const h = (await resp.json()).hourly;
    return h.time
        .map((time, i) => ({ time: time * 1000, cloud: h.cloud_cover[i], temperature: h.temperature_2m[i], rain: h.precipitation_probability?.[i] }))
        .filter((x) => x.time >= from - 1800000 && x.time <= to + 1800000 && x.cloud != null);
}
