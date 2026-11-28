// Claufari: the looks of Claude's visible pointer.
//
// The pointer is drawing only: it shows someone watching where Claude just clicked or hovered.
// Each style has a body (drawn with its hot spot at 0,0) and a pulse (drawn around 0,0, shown
// growing and fading on each click). The person picks a style from the toolbar button.
// Shapes are given as [tag, attributes, children] so they can be built without innerHTML.
(function (root) {
  'use strict';

  const INK = '#1c1e26';
  const CREAM = '#f6efe6';
  const ORANGE = '#e2703a';
  const HOT = '#ff8a3d';
  const ARROW = 'M0,0 L0,21 L5.4,16.2 L9.3,24.6 L12.9,23 L9,14.8 L16.2,14.8 Z';
  const ring = (r, color, width, opacity, extra) => ['circle', Object.assign({ r, fill: 'none', stroke: color, 'stroke-width': width, opacity: opacity == null ? 1 : opacity }, extra || {})];

  function ticks() {
    const out = [];
    for (let i = 0; i < 8; i++) {
      const a = (i * Math.PI) / 4;
      const at = { x1: (11 * Math.cos(a)).toFixed(1), y1: (11 * Math.sin(a)).toFixed(1), x2: (18 * Math.cos(a)).toFixed(1), y2: (18 * Math.sin(a)).toFixed(1), 'stroke-linecap': 'square' };
      out.push(['line', Object.assign({ stroke: '#ffffff', 'stroke-width': 4.4 }, at)]);
      out.push(['line', Object.assign({ stroke: '#000000', 'stroke-width': 2.2 }, at)]);
    }
    return out;
  }

  function cross(color, width) {
    const out = [ring(9, color, width)];
    for (const [dx, dy] of [[0, -1], [0, 1], [-1, 0], [1, 0]]) out.push(['line', { x1: dx * 4, y1: dy * 4, x2: dx * 16, y2: dy * 16, stroke: color, 'stroke-width': width, 'stroke-linecap': 'square' }]);
    return out;
  }

  function brackets(color, width) {
    const out = [];
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
      out.push(['path', { d: `M${sx * 24},${sy * 16} L${sx * 24},${sy * 24} L${sx * 16},${sy * 24}`, fill: 'none', stroke: color, 'stroke-width': width, 'stroke-linecap': 'square' }]);
    }
    return out;
  }

  const STYLES = {
    orb: {
      label: 'Orb',
      // Three rings on one step (5.5, 11, 16.5): a solid core with a white edge so it reads on
      // any page, a soft halo that breathes, and a fine outer ring.
      body: [
        ring(16.5, HOT, 1.2, 0.38),
        ['circle', { r: 11, fill: HOT, opacity: 0.24, class: 'breathe' }],
        ['circle', { r: 5.5, fill: HOT, stroke: '#ffffff', 'stroke-width': 1.8 }],
      ],
      pulse: [ring(24, HOT, 2, 0.8)],
    },
    needle: {
      label: 'Needle',
      body: [['g', { transform: 'rotate(-32)' }, [
        ['path', { d: 'M0,0 L7.5,17 L0,34 L-7.5,17 Z', fill: 'none', stroke: CREAM, 'stroke-width': 3.2, 'stroke-linejoin': 'round' }],
        ['path', { d: 'M0,0 L7.5,17 L-7.5,17 Z', fill: ORANGE }],
        ['path', { d: 'M0,34 L7.5,17 L-7.5,17 Z', fill: INK }],
        ['circle', { cx: 0, cy: 17, r: 2.6, fill: CREAM }],
      ]]],
      pulse: [ring(15, HOT, 2.4, 0.9), ring(23, HOT, 1.4, 0.4)],
    },
    tag: {
      label: 'Name tag',
      body: [
        ['path', { d: ARROW, fill: ORANGE, stroke: '#ffffff', 'stroke-width': 1.8, 'stroke-linejoin': 'round' }],
        ['rect', { x: 13, y: 22, width: 52, height: 19, rx: 9.5, fill: ORANGE, stroke: '#ffffff', 'stroke-width': 1.4 }],
        ['text', { x: 39, y: 35.6, 'text-anchor': 'middle', 'font-family': '-apple-system, Helvetica Neue, Helvetica, sans-serif', 'font-size': 11.5, 'font-weight': 600, fill: '#ffffff', text: 'Claude' }],
      ],
      pulse: [['circle', { r: 16, fill: HOT, opacity: 0.22 }], ring(16, HOT, 2, 0.85)],
    },
    classic: {
      label: 'Classic',
      body: [
        ['path', { d: ARROW, transform: 'translate(2.2,2.2)', fill: '#000000', opacity: 0.32 }],
        ['path', { d: ARROW, fill: '#000000', stroke: '#ffffff', 'stroke-width': 2, 'stroke-linejoin': 'miter' }],
      ],
      pulse: ticks(),
    },
    reticle: {
      label: 'Reticle',
      body: cross('#06220f', 4.6).concat(cross('#3dff86', 2), [['rect', { x: -1.6, y: -1.6, width: 3.2, height: 3.2, fill: '#3dff86', stroke: '#06220f', 'stroke-width': 0.8 }]]),
      pulse: brackets('#06220f', 4.6).concat(brackets('#3dff86', 2)),
    },
    arcade: {
      label: 'Arcade',
      body: [
        ['path', { d: ARROW, transform: 'translate(3,3)', fill: '#29e6ff' }],
        ['path', { d: ARROW, fill: '#ff2fb3', stroke: INK, 'stroke-width': 1.6, 'stroke-linejoin': 'miter' }],
        ['path', { d: 'M2.6,5 L2.6,15.4 L6,12.4', fill: 'none', stroke: '#ffffff', 'stroke-width': 1.4, opacity: 0.85 }],
      ],
      pulse: [ring(17, '#29e6ff', 2.6, 1, { cx: 2.5, cy: 2.5 }), ring(17, '#ff2fb3', 2.6)],
    },
  };

  const SVG = 'http://www.w3.org/2000/svg';

  // Builds the shapes of a spec into `parent` (an SVG element of `doc`).
  function draw(doc, parent, specs) {
    for (const [tag, attrs, kids] of specs) {
      const el = doc.createElementNS(SVG, tag);
      for (const [key, value] of Object.entries(attrs || {})) {
        if (key === 'text') el.textContent = String(value);
        else el.setAttribute(key, String(value));
      }
      if (kids) draw(doc, el, kids);
      parent.appendChild(el);
    }
    return parent;
  }

  // A 1x1 SVG that lets its drawing spill out: the drawing's 0,0 is the element's top left.
  function make(doc, specs) {
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('width', '1');
    svg.setAttribute('height', '1');
    svg.setAttribute('overflow', 'visible');
    svg.style.overflow = 'visible';
    return draw(doc, svg, specs);
  }

  root.CISPointers = { DEFAULT: 'orb', STYLES, names: Object.keys(STYLES), has: (name) => Object.prototype.hasOwnProperty.call(STYLES, name), make };
})(typeof globalThis !== 'undefined' ? globalThis : this);
