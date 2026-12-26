// SVG overlays on the sky grid.  Every function draws into an <svg> whose
// viewBox is the stage in px; positions come from the same SkyGeometry as the
// text, so lines sit on the glyph cells.
import { svgEl } from './ui/dom.js';

const cellX = (col, m) => (col + 0.5) * m.cw;
const cellY = (row, m) => (row + 0.5) * m.ch;

function sizeSvg(svg, m) {
    svg.setAttribute('viewBox', `0 0 ${m.width} ${m.height}`);
    svg.setAttribute('width', m.width);
    svg.setAttribute('height', m.height);
}

/** Altitude lines (horizon view) or horizon circle and grid (planisphere). */
export function drawGrid(svg, geo, m, { showGrid = true } = {}) {
    sizeSvg(svg, m);
    const parts = [];
    if (geo.mode === 'planisphere') {
        const c = geo.projectExact(90, 0);
        const cx = cellX(c.col, m);
        const cy = cellY(c.row, m);
        // The horizon circle stays: it is the boundary of the visible sky.
        // In cells the circle is an ellipse; in px it is round.
        const ring = (alt, cls) => {
            const p = geo.projectExact(alt, 0);
            const r = Math.hypot(cellX(p.col, m) - cx, cellY(p.row, m) - cy);
            parts.push(svgEl('circle', { cx, cy, r, class: cls }));
        };
        if (showGrid) {
            for (let alt = 15; alt < 90; alt += 15) ring(alt, 'grid-line');
            for (let az = 0; az < 360; az += 15) {
                const p = geo.projectExact(0, az);
                parts.push(svgEl('line', { x1: cx, y1: cy, x2: cellX(p.col, m), y2: cellY(p.row, m), class: 'grid-line' }));
            }
        }
        ring(0, 'horizon-ring');
    } else if (showGrid) {
        for (const alt of geo.altLines()) { // the ASCII horizon is the line at 0
            const y = cellY(geo.projectExact(alt, geo.centerAz).row, m);
            parts.push(svgEl('line', { x1: 0, y1: y, x2: m.width, y2: y, class: 'grid-line' }));
        }
    }
    svg.replaceChildren(...parts);
}

/** Names of the constellations; their lines are on the canvas (skyLayers.js). */
export function drawFigureLabels(svg, m, labels) {
    sizeSvg(svg, m);
    svg.replaceChildren(...labels.map((l) => svgEl('text', { x: l.x, y: l.y + 4, class: `con-label${l.below ? ' below' : ''}` }, l.text)));
}
