// Runtime for components generated from the design's .dc.html files.
import React from 'react';

// Base class for design logic: a React class component whose render() is
// generated from the template and fed by renderVals().
export class DCLogic extends React.Component {
  // Designs without a constructor read this.state too (as on the canvas).
  state = {};
  renderVals() {
    return {};
  }
}

const camel = (p) =>
  p.startsWith('--')
    ? p
    : p.replace(/^-(webkit|moz|ms)-/, (m, v) => v[0].toUpperCase() + v.slice(1) + '-').replace(/-([a-z])/g, (_, c) => c.toUpperCase());

const cache = new Map();

// Inline CSS string (with values already filled in) → React style object.
export function sx(css) {
  if (css == null || css === '') return undefined;
  if (typeof css === 'object') return css;
  let hit = cache.get(css);
  if (hit) return hit;
  hit = {};
  let depth = 0, q = null, cur = '';
  const flush = () => {
    const i = cur.indexOf(':');
    if (i > 0) {
      const prop = cur.slice(0, i).trim(), val = cur.slice(i + 1).trim();
      if (prop && val && val !== 'undefined' && val !== 'null') hit[camel(prop)] = val;
    }
    cur = '';
  };
  for (const ch of String(css)) {
    if (q) { if (ch === q) q = null; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ';' && depth === 0) { flush(); continue; }
    cur += ch;
  }
  flush();
  if (cache.size > 5000) cache.clear();
  cache.set(css, hit);
  return hit;
}
