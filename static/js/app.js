// asciisky bootstrap: settings -> auth -> view -> controls -> first update.
// No timers stand in for an order (O15).
import { CONFIG, LAYERS, THEMES, debugLog } from './constants.js';
import { t, setLanguage, getCurrentLanguage, applyStaticTexts } from './i18n.js';
import { settingsManager } from './settings.js';
import { initAuth, openAuthDialog } from './auth.js';
import { SkyView } from './skyView.js';
import { SkyData } from './skyData.js';
import { SunpathChart } from './sunpathChart.js';
import { LocationDialog } from './locationDialog.js';
import { TimeInputDialog } from './timeInputDialog.js';
import { MagnitudeFilterDialog, fetchFilters } from './magnitudeFilterDialog.js';
import { ObjectList, DetailPanel } from './ui/panels.js';
import { openHelp } from './ui/help.js';
import { AppDialog } from './ui/dialog.js';
import { el } from './ui/dom.js';
import { compassPoint, displayName, fmtDateTime, fmtNumber } from './ui/format.js';
import { loadCatalog, loadFigures } from './catalog.js';
import { describe, hitKey, hitTitle } from './features/objectInfo.js';
import { bodyAt, loadNight } from './features/night.js';
import { SearchDialog, figureCentre } from './features/searchDialog.js';
import { LayersDialog } from './features/layersDialog.js';
import { NightDialog } from './features/nightDialog.js';
import { EventsDialog } from './features/eventsDialog.js';
import { SatellitesDialog, passTrack } from './features/satellitesDialog.js';
import { newVersionAvailable } from './features/version.js';
import { Sidebar } from './features/sidebar.js';
import { Timelapse } from './features/timelapse.js';
import { Immersive } from './features/immersive.js';
import { LiveCompass, compassAvailable } from './features/compass.js';
import { lang } from './skyLayers.js';

const $ = (id) => document.getElementById(id);
const SOLAR_DAY_MIN = 24 * 60;
const MAX_OFFSET_MIN = 525600;
const narrow = () => matchMedia('(max-width: 767px)').matches;

const state = {
    selected: null, // { kind, obj } as features/objectInfo.js knows it
    filters: null,
    layers: {},
    catalog: null,
    figures: null,
    night: null,
    track: null,    // a satellite's pass
    frameTime: null, // the time the time-lapse shows
};

let view;
let data;
let list;
let detail;
let sunpath;
let locationDialog;
let timeDialog;
let filterDialog;
let appearanceDialog;
let menuDialog;
let searchDialog;
let layersDialog;
let nightDialog;
let eventsDialog;
let satellitesDialog;
let timelapse;
let compass;
let immersive;
let sidebar;
let updateTimer = null;
let tickTimer = null;
let updateDebounce = null;
let scrubReady = false;

// ----- theme and language -----

function applyTheme(theme) {
    const root = document.documentElement;
    root.dataset.theme = theme;
    const bg = getComputedStyle(root).getPropertyValue('--bg').trim();
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', bg || '#efe3c6');
    view?.scheduleRender(); // the canvas takes its colours from the theme
}

function applyLanguage() {
    document.documentElement.lang = getCurrentLanguage();
    document.querySelector('meta[name="description"]')?.setAttribute('content', t('page_description'));
    applyStaticTexts(document);
    view.setLanguage(
        { north: t('north'), east: t('east'), south: t('south'), west: t('west') },
        displayName,
    );
    updateLocationTitle();
    updateTimeDisplay();
    list.render();
    updatePlayButton();
    onImmersive(immersive.active);
    immersive.render();
    sidebar.render();
    refreshDetail();
    updateCounts();
    updateAuthButton();
}

function openAppearance() {
    if (!appearanceDialog) appearanceDialog = new AppDialog('appearance-dialog');
    const render = () => {
        appearanceDialog.setTitle(t('appearance'));
        const current = settingsManager.getTheme();
        const themes = el('div', { class: 'swatches', role: 'group', 'aria-label': t('theme') },
            THEMES.map((name) => el('button', {
                type: 'button', class: 'swatch', 'data-swatch': name,
                'aria-pressed': String(name === current),
                onclick: () => { settingsManager.setTheme(name); applyTheme(name); render(); },
            }, el('span', { class: 'swatch-dot', 'aria-hidden': 'true' }), t(`theme_${name}`))));
        const lang = getCurrentLanguage();
        const langs = el('div', { class: 'segmented', role: 'group', 'aria-label': t('language') },
            [['de', 'Deutsch'], ['en', 'English']].map(([code, label]) => el('button', {
                type: 'button', class: 'seg-btn', 'aria-pressed': String(code === lang), lang: code,
                onclick: () => { settingsManager.setLanguage(code); setLanguage(code); applyLanguage(); render(); },
            }, label)));
        appearanceDialog.setBody(
            el('h3', {}, t('theme')), themes,
            el('h3', {}, t('language')), langs,
            el('p', { class: 'dialog-hint' }, t('theme_hint')));
    };
    render();
    appearanceDialog.open();
}

// ----- location, time -----

/** The time the sky shows (ms). */
const skyTime = () => state.frameTime ?? settingsManager.getSkyDate().getTime();
const timeZone = () => settingsManager.getLocation().timezone || undefined;
const place = () => ({ location: settingsManager.getLocation(), date: skyTime(), timeZone: timeZone() });

/** Bring the fixed sky to the time shown. */
function placeSky() {
    const { latitude, longitude } = settingsManager.getLocation();
    view.setPlace(skyTime(), latitude, longitude);
}

/** Show the sky of a moment (ms). */
function goTo(time) {
    timelapse.stop();
    setOffset((time - Date.now()) / 60000);
}

function updateLocationTitle() {
    const loc = settingsManager.getLocation();
    $('location-name').textContent = loc.name || `${loc.latitude.toFixed(2)}, ${loc.longitude.toFixed(2)}`;
    $('location-btn').title = t('location_settings');
}

function updateTimeDisplay() {
    const date = new Date(skyTime());
    let parts;
    try {
        parts = fmtDateTime(date, timeZone(), { short: narrow() });
    } catch (_) {
        parts = fmtDateTime(date, undefined, { short: narrow() });
    }
    $('time-date').textContent = parts.day;
    $('time-clock').textContent = parts.time;
    immersive.setTime(date.getTime());
    const simulated = state.frameTime !== null || settingsManager.isSimulatedTimeEnabled();
    $('time-sim').hidden = !simulated;
    // On phones the "now" button stands in for the SIM badge (layout.css).
    $('time-bar').classList.toggle('is-sim', simulated);
}

function shiftTime(deltaMinutes) {
    timelapse.stop();
    const next = Math.max(-MAX_OFFSET_MIN, Math.min(MAX_OFFSET_MIN, settingsManager.getSimulatedOffsetMinutes() + deltaMinutes));
    setOffset(next);
}

function setOffset(minutes) {
    settingsManager.setSimulatedTime(minutes);
    updateTimeDisplay();
    if (state.track && Math.abs(skyTime() - state.track.end) > 1800000) setTrack(null);
    placeSky();
    refreshNight();
    requestUpdate(120);
}

async function changeLocation(loc) {
    await settingsManager.setLocation(loc.latitude, loc.longitude, loc.elevation, loc.name);
    timelapse.stop();
    data.reset();
    view.setBodies({});
    setTrack(null);
    state.night = null;
    placeSky();
    refreshNight();
    updateLocationTitle();
    updateTimeDisplay();
    requestUpdate();
}

// ----- data -----

function requestUpdate(delayMs = 0) {
    clearTimeout(updateDebounce);
    updateDebounce = setTimeout(() => {
        data.update({
            location: settingsManager.getLocation(),
            timeISO: settingsManager.getSimulatedTimeISO(),
        });
    }, delayMs);
}

function startTimers() {
    stopTimers();
    updateTimer = setInterval(() => {
        if (state.frameTime === null) requestUpdate();
        keepUp();
    }, CONFIG.UPDATE_INTERVAL_MS);
    let ticks = 0;
    tickTimer = setInterval(() => {
        if (state.frameTime !== null) return;
        updateTimeDisplay();
        // A satellite moves by the second, the stars by a cell in minutes.
        if (state.track || ticks++ % 10 === 0) placeSky();
    }, 1000);
}

/** What changes rarely: the night turns over at noon, the server gets a new version. */
async function keepUp() {
    const { night } = state;
    if (state.frameTime === null && (!night || skyTime() < night.start || skyTime() >= night.end)) refreshNight();
    if (await newVersionAvailable()) $('update-banner').hidden = false;
}

function stopTimers() {
    clearInterval(updateTimer);
    clearInterval(tickTimer);
    updateTimer = null;
    tickTimer = null;
}

function setLoading(on) {
    clearTimeout(setLoading._t);
    // Only show the indicator when loading takes noticeably long.
    if (on) setLoading._t = setTimeout(() => { $('loading').hidden = false; }, 300);
    else $('loading').hidden = true;
}

function setError(error) {
    const banner = $('status-banner');
    if (!error) {
        banner.hidden = true;
        return;
    }
    $('status-text').textContent = t('data_stale');
    banner.hidden = false;
}

function updateCounts() {
    const bodies = Object.values(data?.bodies || {});
    const up = (type) => bodies.filter((b) => b.type === type && b.altitude > 0).length;
    const f = state.filters;
    const ast = f ? `${t('asteroids')} ≤ ${fmtNumber(f.asteroidMaxMagnitude)}: ${up('asteroid')}` : '';
    const com = f ? `${t('comets')} ≤ ${fmtNumber(f.cometMaxMagnitude)}: ${up('comet')}` : '';
    $('counts').textContent = [ast, com].filter(Boolean).join(' · ');
}

// ----- the night, for curves and the time-lapse -----

async function refreshNight() {
    const { location, date } = place();
    try {
        const night = await loadNight(location, date);
        if (skyTime() < night.start || skyTime() >= night.end || settingsManager.getLocation() !== location) return;
        state.night = night;
        immersive.setNight(night, timeZone());
        updateTimeDisplay();
        refreshDetail();
    } catch (error) {
        console.error('Night failed:', error);
    }
}

async function toggleTimelapse() {
    if (timelapse.playing) {
        timelapse.stop();
        return;
    }
    const { location, date } = place();
    let night;
    try {
        night = await loadNight(location, date);
    } catch (error) {
        console.error('Night failed:', error);
        setError(error);
        return;
    }
    setTrack(null);
    timelapse.start({ date, night, bodies: data.bodies, sky: view.sky });
    updatePlayButton();
}

/** The slider of the time panel moves: show that moment from the night's tracks. */
function onScrub(time) {
    if (timelapse.playing) timelapse.stop();
    if (!scrubReady) {
        timelapse.prepare({ night: state.night, bodies: data.bodies, sky: view.sky });
        scrubReady = true;
    }
    timelapse.show(time);
}

function onScrubEnd(time) {
    scrubReady = false;
    state.frameTime = null;
    goTo(time);
}

function onFrame(time, bodies) {
    state.frameTime = time;
    view.setBodies(bodies);
    placeSky();
    updateTimeDisplay();
}

function onTimelapseStop(time) {
    state.frameTime = null;
    updatePlayButton();
    setOffset((time - Date.now()) / 60000);
}

function updatePlayButton() {
    const btn = $('time-play');
    btn.textContent = timelapse.playing ? '■' : '▶';
    btn.title = t(timelapse.playing ? 'timelapse_stop' : 'timelapse_start');
    btn.setAttribute('aria-label', btn.title);
    btn.classList.toggle('is-active', timelapse.playing);
}

// ----- satellites -----

function setTrack(track) {
    state.track = track;
    view.setTrack(track);
}

function showPass(pass) {
    const track = passTrack(pass, timeZone());
    clearSelection();
    goTo(Date.parse(pass.start));
    setTrack(track);
    // A pass crosses the sky: only the planisphere shows all of it.
    view.setView({ mode: 'planisphere', zoom: 1 });
    persistView(view.view);
}

// ----- selection -----

function refreshDetail() {
    const sel = state.selected;
    if (!sel || sel.choice || !view.sky) return;
    if (sel.kind === 'body') {
        // Keep the last values until the object is back.
        sel.obj = Object.values(data.bodies || {}).find((b) => b.name === sel.obj.name) || sel.obj;
    }
    detail.showObject(describe(sel, {
        sky: view.sky, location: settingsManager.getLocation(), timeZone: timeZone(), night: state.night, catalog: state.catalog,
        onTime: (time) => {
            const { kind, obj } = sel;
            goTo(time);
            const at = kind === 'body' ? bodyAt(state.night, obj.name, time) || obj : view.sky.toAltAz(obj.ra, obj.dec);
            view.lookAt(at.altitude, at.azimuth);
        },
    }));
}

function select(hit, { reveal = false } = {}) {
    if (!hit) {
        clearSelection();
        return;
    }
    const { kind, obj } = hit;
    const isBody = kind === 'body';
    state.selected = { kind, obj };
    view.setSelected(isBody ? obj.name : null);
    view.setMarked(isBody ? null : { ra: obj.ra, dec: obj.dec, label: hitTitle(hit) });
    list.update({ selectedName: isBody ? obj.name : null });
    refreshDetail();
    if (reveal) {
        const at = isBody ? obj : view.sky.toAltAz(obj.ra, obj.dec);
        view.lookAt(at.altitude, at.azimuth);
        view.ping();
    }
    if (narrow()) {
        list.setSheet('peek');
        keepClear();
    }
}

/** Phones: the details shrink to their title when they would cover the chosen object. */
function keepClear() {
    if (immersive.active) return;
    // After the next frame the object is where the view has turned to.
    requestAnimationFrame(() => requestAnimationFrame(() => {
        const y = view.chosenY();
        const top = $('detail-panel').getBoundingClientRect().top;
        if (state.selected && y !== null && y > top - 24) detail.setSheet('peek');
    }));
}

function clearSelection() {
    state.selected = null;
    view.setSelected(null);
    view.setMarked(null);
    list.update({ selectedName: null });
    detail.hide();
}

function onSkyTap(hits) {
    if (!hits.length) {
        clearSelection();
        return;
    }
    // Several objects equally near: offer a choice.
    const near = hits.filter((h) => h.d - hits[0].d < 0.5);
    const unique = [...new Map(near.map((h) => [hitKey(h), h])).values()].slice(0, 8);
    if (unique.length > 1) {
        state.selected = { choice: true };
        detail.showChoice(unique);
    } else {
        select(unique[0]);
    }
}

/** A search result: select it, or show a constellation. */
function pickFound({ kind, obj }) {
    if (kind !== 'constellation') {
        select({ kind, obj }, { reveal: true });
        return;
    }
    clearSelection();
    if (!state.layers.constellations) setLayer('constellations', true);
    const at = figureCentre(obj, state.catalog.byHip);
    view.setMarked({ ...at, label: obj[lang()] });
    const { altitude, azimuth } = view.sky.toAltAz(at.ra, at.dec);
    view.lookAt(altitude, azimuth);
    view.ping();
}

/** From the night's list: go to the best time and select. */
function pickOfNight(kind, obj, time) {
    goTo(time);
    if (kind !== 'body') {
        select({ kind, obj }, { reveal: true });
        return;
    }
    const body = Object.values(data.bodies).find((b) => b.name === obj);
    if (!body) return;
    // The server's answer for the new time follows; its track is known now.
    select({ kind, obj: { ...body, ...(bodyAt(state.night, obj, time) || {}) } }, { reveal: true });
}

function pickEvent(event, time) {
    const showerNight = event.type === 'shower' ? 23 * 3600000 : 0; // the peak is a day, show its night
    goTo(time + showerNight);
    if (event.type === 'shower') {
        select({ kind: 'radiant', obj: event.shower }, { reveal: true });
        return;
    }
    if (event.best) view.lookAt(event.altitude, event.azimuth);
    const name = event.bodies[0];
    const body = Object.values(data.bodies).find((b) => b.name === name);
    if (body) select({ kind: 'body', obj: body });
}

// ----- view controls -----

function persistView(v) {
    settingsManager.setViewMode(v.mode);
    if (v.mode === 'planisphere') {
        settingsManager.setPlanisphereRotation(v.rotation);
        settingsManager.setPlanisphereZoom(v.zoom);
    } else {
        settingsManager.setCenterAz(v.centerAz);
        settingsManager.setFov(v.fov);
    }
}

function onViewChange(v) {
    const horizon = v.mode === 'horizon';
    $('view-horizon').setAttribute('aria-selected', String(horizon));
    $('view-planisphere').setAttribute('aria-selected', String(!horizon));
    $('zoom-label').textContent = horizon ? `${Math.round(v.fov)}°` : `${fmtNumber(v.zoom, Math.round(v.zoom * 10) % 10 ? 1 : 0)}×`;
    $('zoom-in').disabled = horizon ? v.fov <= CONFIG.FOV_LEVELS.at(-1) : v.zoom >= CONFIG.PLANISPHERE_ZOOM_LEVELS.at(-1);
    $('zoom-out').disabled = horizon ? v.fov === CONFIG.FOV_LEVELS[0] : v.zoom === CONFIG.PLANISPHERE_ZOOM_LEVELS[0];
    $('compass').textContent = horizon
        ? `${compassPoint(v.centerAz)} ${Math.round(v.centerAz)}°`
        : `⟲ ${Math.round(v.rotation)}°`;
}

function turnStep() {
    const v = view.view;
    return v.mode === 'planisphere' ? 15 : Math.max(5, v.fov / 24);
}

function setLayer(name, on) {
    state.layers[name] = on;
    settingsManager.setLayer(name, on);
    $(`layer-${name}`)?.setAttribute('aria-pressed', String(on));
    view.setLayers({ [name]: on });
}

async function setCulture(id) {
    settingsManager.setCulture(id);
    try {
        const figures = await loadFigures(id);
        if (settingsManager.getCulture() !== id) return;
        state.figures = figures;
        view.setFigures(figures);
    } catch (error) {
        console.error('Constellations failed:', error);
        if (id !== 'western') setCulture('western');
    }
}

/** The fixed sky loads beside the bodies; without it the rest still works. */
async function startCatalog() {
    try {
        state.catalog = await loadCatalog();
    } catch (error) {
        console.error('Sky catalogue failed:', error);
        setError(error);
        return;
    }
    view.setCatalog(state.catalog);
    await setCulture(settingsManager.getCulture());
    refreshDetail();
}

function toggleCompass() {
    if (compass.active) {
        compass.stop();
        return;
    }
    if (view.view.mode !== 'horizon' || view.view.fov > 90) view.setView({ mode: 'horizon', fov: 90 });
    $('live-compass').setAttribute('aria-pressed', 'true');
    compass.start();
}

function onCompassStop(reason) {
    $('live-compass').setAttribute('aria-pressed', 'false');
    persistView(view.view);
    if (reason) {
        const dialog = new AppDialog('compass-dialog');
        dialog.setTitle(t('live_compass'));
        dialog.setBody(el('p', {}, t(reason)));
        dialog.onClose = () => dialog.dialog.remove();
        dialog.open();
    }
}

function onImmersive(active) {
    const btn = $('fullscreen-btn');
    btn.textContent = active ? '✕' : '⛶';
    btn.title = t(active ? 'fullscreen_leave' : 'fullscreen');
    btn.setAttribute('aria-label', btn.title);
    updateTimeDisplay();
}

const openSunpath = () => sunpath.open(settingsManager.getLocation(), settingsManager.getSkyDate());

/** Phones: everything that has no room in the title bar. */
function openMenu() {
    if (!menuDialog) menuDialog = new AppDialog('menu-dialog');
    menuDialog.setTitle('ASCII Sky');
    const entry = (symbol, text, run) => el('li', {}, el('button', { type: 'button', class: 'object-row menu-row', onclick: () => { menuDialog.close(); run(); } },
        el('span', { class: 'obj-symbol', 'aria-hidden': 'true' }, symbol), el('span', { class: 'obj-name' }, text)));
    menuDialog.setBody(el('ul', { class: 'object-list' },
        entry('🌙', t('tonight'), () => nightDialog.open()),
        entry('📅', t('calendar'), () => eventsDialog.open()),
        entry('🛰', t('satellites'), () => satellitesDialog.open()),
        entry('☉', t('sunpath_curve'), openSunpath),
        entry('🎨', t('appearance'), openAppearance),
        entry('👤', updateAuthButton.user ? `${t('account')}: ${updateAuthButton.user.username}` : t('login_register'), openAuthDialog),
        entry('?', t('help_title'), openHelp)));
    menuDialog.open();
}

function bindControls() {
    $('location-btn').addEventListener('click', () => locationDialog.open(settingsManager.getLocation()));
    $('appearance-btn').addEventListener('click', openAppearance);
    $('auth-btn').addEventListener('click', openAuthDialog);
    $('help-btn').addEventListener('click', openHelp);
    $('search-btn').addEventListener('click', () => searchDialog.open());
    $('night-btn').addEventListener('click', () => nightDialog.open());
    $('events-btn').addEventListener('click', () => eventsDialog.open());
    $('satellites-btn').addEventListener('click', () => satellitesDialog.open());
    $('menu-btn').addEventListener('click', openMenu);
    $('layers-btn').addEventListener('click', () => layersDialog.open());
    $('time-play').addEventListener('click', toggleTimelapse);
    $('fullscreen-btn').addEventListener('click', () => immersive.toggle());
    $('live-compass').hidden = !compassAvailable();
    $('live-compass').addEventListener('click', toggleCompass);

    $('time-day-minus').addEventListener('click', () => shiftTime(-SOLAR_DAY_MIN));
    $('time-hour-minus').addEventListener('click', () => shiftTime(-60));
    $('time-hour-plus').addEventListener('click', () => shiftTime(60));
    $('time-day-plus').addEventListener('click', () => shiftTime(SOLAR_DAY_MIN));
    $('time-now').addEventListener('click', () => goTo(Date.now()));
    $('time-display').addEventListener('click', () => { timelapse.stop(); timeDialog.open(); });

    $('view-horizon').addEventListener('click', () => { view.setView({ mode: 'horizon' }); persistView(view.view); });
    $('view-planisphere').addEventListener('click', () => { view.setView({ mode: 'planisphere' }); persistView(view.view); });
    for (const name of ['stars', 'constellations', 'messier', 'grid']) {
        $(`layer-${name}`).addEventListener('click', () => setLayer(name, !state.layers[name]));
    }
    $('sunpath-btn').addEventListener('click', openSunpath);
    $('zoom-in').addEventListener('click', () => view.stepZoom(1));
    $('zoom-out').addEventListener('click', () => view.stepZoom(-1));
    $('turn-left').addEventListener('click', () => view.turn(-turnStep()));
    $('turn-right').addEventListener('click', () => view.turn(turnStep()));
    $('status-retry').addEventListener('click', () => requestUpdate());
    $('update-reload').addEventListener('click', () => window.location.reload());
    $('update-later').addEventListener('click', () => { $('update-banner').hidden = true; });

    document.addEventListener('keydown', onKey);
    document.addEventListener('visibilitychange', () => {
        // Pause in background tabs and catch up at once when shown (O13).
        if (document.hidden) {
            stopTimers();
            timelapse.stop();
            compass.stop();
        } else {
            updateTimeDisplay();
            placeSky();
            requestUpdate();
            keepUp();
            startTimers();
        }
    });
    window.addEventListener('locationTimezoneUpdated', updateTimeDisplay);
}

function onKey(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (document.querySelector('dialog[open]')) return;
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    const actions = {
        ArrowLeft: () => view.turn(-turnStep()),
        ArrowRight: () => view.turn(turnStep()),
        ArrowUp: () => view.tilt(turnStep()),
        ArrowDown: () => view.tilt(-turnStep()),
        '+': () => view.stepZoom(1),
        '=': () => view.stepZoom(1),
        '-': () => view.stepZoom(-1),
        h: () => $('view-horizon').click(),
        p: () => $('view-planisphere').click(),
        t: () => goTo(Date.now()),
        '/': () => searchDialog.open(),
        s: () => searchDialog.open(),
        n: () => nightDialog.open(),
        c: () => eventsDialog.open(),
        l: () => layersDialog.open(),
        ' ': toggleTimelapse,
        '[': () => shiftTime(-60),
        ']': () => shiftTime(60),
        '{': () => shiftTime(-SOLAR_DAY_MIN),
        '}': () => shiftTime(SOLAR_DAY_MIN),
        f: () => immersive.toggle(),
        b: () => { if (!narrow() && !immersive.active) sidebar.toggle(); },
        Escape: () => { if (state.selected) clearSelection(); else if (immersive.active) immersive.leave(); },
    };
    const action = actions[e.key] || actions[e.key.toLowerCase?.()];
    if (!action) return;
    e.preventDefault();
    action();
}

function updateAuthButton(user = undefined) {
    if (user !== undefined) updateAuthButton.user = user;
    const u = updateAuthButton.user;
    const btn = $('auth-btn');
    btn.title = u ? `${t('account')}: ${u.username}` : t('login_register');
    btn.setAttribute('aria-label', btn.title);
    btn.classList.toggle('is-active', !!u);
}

// ----- start -----

async function main() {
    await settingsManager.initialize();
    const lang = settingsManager.getLanguage() || ((navigator.language || '').toLowerCase().startsWith('de') ? 'de' : 'en');
    setLanguage(lang);
    applyTheme(settingsManager.getTheme());
    await initAuth((user) => updateAuthButton(user));

    state.layers = settingsManager.getLayers();

    view = new SkyView($('sky'), {
        onSelect: onSkyTap,
        onViewChange,
        onViewCommit: persistView,
        onGrab: () => compass.stop(),
    });
    view.setView({
        mode: settingsManager.getViewMode(),
        centerAz: settingsManager.getCenterAz(),
        fov: settingsManager.getFov() ?? CONFIG.DEFAULT_FOV,
        rotation: settingsManager.getPlanisphereRotation(),
        zoom: settingsManager.getPlanisphereZoom(),
    });
    view.setLayers(state.layers);
    for (const [name] of LAYERS) $(`layer-${name}`)?.setAttribute('aria-pressed', String(state.layers[name]));

    list = new ObjectList($('list-panel'), {
        onPick: (body) => select({ kind: 'body', obj: body }, { reveal: true }),
        onFilters: () => filterDialog.open(),
    });
    detail = new DetailPanel($('detail-panel'), {
        onClose: clearSelection,
        onPick: (hit) => select(hit),
    });
    sunpath = new SunpathChart();
    locationDialog = new LocationDialog((loc) => changeLocation(loc));
    timeDialog = new TimeInputDialog((offset) => setOffset(offset));
    filterDialog = new MagnitudeFilterDialog((filters) => {
        state.filters = filters;
        list.update({ filters });
        updateCounts();
        requestUpdate();
    });

    searchDialog = new SearchDialog({
        source: () => ({ bodies: data.bodies, catalog: state.catalog, figures: state.figures }), sky: () => view.sky, onPick: pickFound,
    });
    layersDialog = new LayersDialog({
        layers: () => state.layers, culture: () => settingsManager.getCulture(),
        cultures: () => state.catalog?.cultures || [], onLayer: setLayer, onCulture: setCulture,
    });
    nightDialog = new NightDialog({ place, catalog: () => state.catalog, onPick: pickOfNight });
    eventsDialog = new EventsDialog({ place, onPick: pickEvent });
    satellitesDialog = new SatellitesDialog({ place, onPick: showPass });
    timelapse = new Timelapse({ onFrame, onStop: onTimelapseStop });
    compass = new LiveCompass({
        onMove: ({ altitude, azimuth }) => view.setView({ centerAz: azimuth, centerAlt: altitude }), onStop: onCompassStop,
    });

    sidebar = new Sidebar({
        layout: document.querySelector('.layout'), panel: $('list-panel'), ...settingsManager.getList(),
        onChange: (s) => settingsManager.setList(s),
    });
    immersive = new Immersive({
        timeBar: $('time-bar'),
        onScrub, onScrubEnd,
        onSpeed: (rate) => { timelapse.rate = rate; },
        onChange: onImmersive,
    });

    data = new SkyData({
        onBodies: (bodies) => {
            if (state.frameTime !== null) return;
            view.setBodies(bodies);
            list.update({ bodies });
            refreshDetail();
            updateCounts();
        },
        onLoading: setLoading,
        onError: setError,
    });

    bindControls();
    placeSky();
    applyLanguage();
    requestUpdate();
    startCatalog();
    refreshNight();
    startTimers();
    fetchFilters().then((filters) => {
        state.filters = filters;
        list.update({ filters });
        updateCounts();
    });
    debugLog('asciisky started');
}

main().catch((error) => {
    console.error('asciisky failed to start:', error);
    const banner = $('status-banner');
    if (banner) {
        $('status-text').textContent = t('error_loading');
        banner.hidden = false;
    }
});
