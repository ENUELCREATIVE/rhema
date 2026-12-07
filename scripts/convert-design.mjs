// Converts the RHEMA design files (design/*.dc.html) into React components
// under src/generated/. Re-run with `npm run convert` after the design changes.
//
// A .dc.html file is a template (inside <x-dc>) plus a logic class
// (`class Component extends DCLogic`). Templates use:
//   {{a.b}}                 dotted lookups into renderVals() or a loop variable
//   <sc-if value="{{x}}">   conditional
//   <sc-for list as>        repeat, with {{$index}}
//   <dc-import name="X">    child component (X.dc.html)
//   <helmet>                page <head> content (fonts, global CSS)
// The logic class is kept verbatim; only asset URLs are remapped.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'htmlparser2';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const designDir = path.join(root, 'design');
const outDir = path.join(root, 'src', 'generated');

// Design asset ids → files in public/ (design/asset-map.json, exported with the designs).
const ASSETS = JSON.parse(fs.readFileSync(path.join(designDir, 'asset-map.json'), 'utf8'));
const mapAssets = (s) =>
  s.replace(/\/_blob\/([a-f0-9]{32})/g, (m, id) => {
    if (!ASSETS[id]) throw new Error('Unknown design asset ' + id);
    return ASSETS[id];
  });

const ATTR_RENAME = {
  class: 'className', for: 'htmlFor', tabindex: 'tabIndex', readonly: 'readOnly',
  maxlength: 'maxLength', minlength: 'minLength', autocomplete: 'autoComplete',
  autofocus: 'autoFocus', colspan: 'colSpan', rowspan: 'rowSpan', crossorigin: 'crossOrigin',
  'xlink:href': 'xlinkHref', 'xml:space': 'xmlSpace', spellcheck: 'spellCheck',
  enterkeyhint: 'enterKeyHint', inputmode: 'inputMode', contenteditable: 'contentEditable',
  // Event handlers written in lowercase (as in plain HTML) → React's names.
  onclick: 'onClick', onscroll: 'onScroll', oninput: 'onInput', onchange: 'onChange', onsubmit: 'onSubmit',
  onkeydown: 'onKeyDown', onkeyup: 'onKeyUp', onfocus: 'onFocus', onblur: 'onBlur', onload: 'onLoad', onerror: 'onError',
  onpointerdown: 'onPointerDown', onpointerup: 'onPointerUp', onmouseenter: 'onMouseEnter', onmouseleave: 'onMouseLeave',
  ontouchstart: 'onTouchStart', ontouchend: 'onTouchEnd',
};
const BOOLEAN_ATTRS = new Set(['disabled', 'checked', 'selected', 'open', 'hidden', 'required',
  'readonly', 'readOnly', 'multiple', 'autofocus', 'autoFocus', 'novalidate', 'noValidate']);
// Parents where React rejects whitespace text children.
const NO_WS = new Set(['table', 'thead', 'tbody', 'tfoot', 'tr', 'colgroup', 'select', 'svg', 'g',
  'defs', 'linearGradient', 'radialGradient', 'clipPath', 'mask', 'ul', 'ol']);
const VOID = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'area', 'base', 'col', 'source', 'track', 'wbr']);

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const HOLE = /\{\{\s*([^}]*?)\s*\}\}/g;

function holeExpr(raw, scope) {
  const p = raw.trim();
  if (/^(true|false|null|undefined)$/.test(p) || /^-?\d+(\.\d+)?$/.test(p) || /^(['"]).*\1$/.test(p)) return p;
  if (!/^[A-Za-z_$][\w$]*(\.[\w$]+)*$/.test(p)) throw new Error('Unsupported hole {{' + raw + '}}');
  const [head, ...rest] = p.split('.');
  const base = scope.has(head) ? head : '$?.' + head;
  return base + rest.map((r) => (/^\d+$/.test(r) ? '?.[' + r + ']' : '?.' + r)).join('');
}

// "a {{x}} b" → JS expression; whole-hole values keep their type.
function valueExpr(value, scope) {
  const whole = value.match(/^\s*\{\{\s*([^}]*?)\s*\}\}\s*$/);
  if (whole) return holeExpr(whole[1], scope);
  if (!HOLE.test(value)) return null;
  HOLE.lastIndex = 0;
  let out = '`', last = 0, m;
  while ((m = HOLE.exec(value))) {
    out += value.slice(last, m.index).replace(/[`\\$]/g, '\\$&') + '${' + holeExpr(m[1], scope) + ' ?? ""}';
    last = HOLE.lastIndex;
  }
  return out + value.slice(last).replace(/[`\\$]/g, '\\$&') + '`';
}

// Split a CSS declaration list, respecting parentheses and quotes.
export function parseStyle(css) {
  const out = {};
  let depth = 0, q = null, cur = '';
  const flush = () => {
    const i = cur.indexOf(':');
    if (i > 0) {
      const prop = cur.slice(0, i).trim(), val = cur.slice(i + 1).trim();
      if (prop && val) out[prop.startsWith('--') ? prop : camel(prop.replace(/^-(webkit|moz|ms)-/, (m, v) => v[0].toUpperCase() + v.slice(1) + '-'))] = val;
    }
    cur = '';
  };
  for (const ch of css) {
    if (q) { if (ch === q) q = null; }
    else if (ch === '"' || ch === "'") q = ch;
    else if (ch === '(') depth++;
    else if (ch === ')') depth--;
    else if (ch === ';' && depth === 0) { flush(); continue; }
    cur += ch;
  }
  flush();
  return out;
}

function attrsJsx(el, scope) {
  const parts = [];
  for (const [name, value] of Object.entries(el.attribs)) {
    if (name.startsWith('hint-')) continue;
    let key = ATTR_RENAME[name] || name;
    if (!ATTR_RENAME[name] && name.includes('-') && !/^(aria|data)-/.test(name)) key = camel(name);
    if (name === 'style') {
      const expr = valueExpr(value, scope);
      parts.push(expr ? `style={sx(${expr})}` : `style={${JSON.stringify(parseStyle(value))}}`);
      continue;
    }
    const expr = valueExpr(value, scope);
    if (expr) parts.push(`${key}={${expr}}`);
    else if (value === '' && BOOLEAN_ATTRS.has(name)) parts.push(`${key}={true}`);
    else if (key === 'value' && (el.name === 'input' || el.name === 'textarea')) parts.push(`defaultValue={${JSON.stringify(value)}}`);
    else parts.push(`${key}={${JSON.stringify(value)}}`);
  }
  return parts.length ? ' ' + parts.join(' ') : '';
}

function textJsx(text, scope) {
  const t = text.replace(/\s+/g, ' ');
  let out = '', last = 0, m;
  HOLE.lastIndex = 0;
  while ((m = HOLE.exec(t))) {
    if (m.index > last) out += `{${JSON.stringify(t.slice(last, m.index))}}`;
    out += `{${holeExpr(m[1], scope)}}`;
    last = HOLE.lastIndex;
  }
  if (last < t.length) out += `{${JSON.stringify(t.slice(last))}}`;
  return out;
}

function childrenJsx(node, scope, ctx) {
  return (node.children || []).map((c) => nodeJsx(c, scope, ctx, node)).join('');
}

function nodeJsx(node, scope, ctx, parent) {
  if (node.type === 'text') {
    if (!node.data.trim()) {
      if (!parent || parent.type === 'root' || NO_WS.has(parent.name) || parent.name === 'x-dc') return '';
      // Whitespace next to a block boundary never renders; keep it between inline siblings.
      return node.data.includes('\n') && (!node.prev || !node.next) ? '' : '{" "}';
    }
    return textJsx(node.data, scope);
  }
  if (node.type === 'comment' || node.type === 'directive') return '';
  if (node.type !== 'tag' && node.type !== 'script' && node.type !== 'style') return '';
  const name = node.name;
  if (name === 'helmet') return '';
  if (name === 'sc-if') {
    return `{${valueExpr(node.attribs.value, scope)} ? (<>${childrenJsx(node, scope, ctx)}</>) : null}`;
  }
  if (name === 'sc-for') {
    const as = node.attribs.as || 'item';
    const inner = new Set(scope); inner.add(as); inner.add('$index');
    return `{(${valueExpr(node.attribs.list, scope)} || []).map((${as}, $index) => (<React.Fragment key={$index}>${childrenJsx(node, inner, ctx)}</React.Fragment>))}`;
  }
  if (name === 'dc-import') {
    const comp = node.attribs.name;
    ctx.imports.add(comp);
    const props = { ...node.attribs }; delete props.name;
    const el = { name: comp, attribs: Object.fromEntries(Object.entries(props).map(([k, v]) => [k.startsWith('hint-') ? k : camel(k), v])) };
    return `<${comp}${attrsJsx(el, scope)} />`;
  }
  const attrs = attrsJsx(node, scope);
  if (VOID.has(name)) return `<${name}${attrs} />`;
  if (name === 'textarea') return `<textarea${attrs} />`;
  if (name === 'style') return `<style>{${JSON.stringify(node.children.map((c) => c.data).join(''))}}</style>`;
  return `<${name}${attrs}>${childrenJsx(node, scope, ctx)}</${name}>`;
}

const find = (node, pred) => {
  if (pred(node)) return node;
  for (const c of node.children || []) { const r = find(c, pred); if (r) return r; }
  return null;
};

function convert(file) {
  const src = fs.readFileSync(path.join(designDir, file), 'utf8');
  const name = path.basename(file, '.dc.html');
  const doc = parseDocument(src, { lowerCaseAttributeNames: false, lowerCaseTags: false, recognizeSelfClosing: true, decodeEntities: true });
  const xdc = find(doc, (n) => n.name === 'x-dc');
  const script = find(doc, (n) => n.name === 'script' && n.attribs && 'data-dc-script' in n.attribs);
  const helmet = find(xdc, (n) => n.name === 'helmet');
  const fonts = [], css = [];
  for (const c of helmet?.children || []) {
    if (c.name === 'link' && c.attribs.rel === 'stylesheet') fonts.push(c.attribs.href);
    if (c.name === 'style') css.push(c.children.map((t) => t.data).join(''));
  }
  const ctx = { imports: new Set() };
  const jsx = childrenJsx(xdc, new Set(), ctx);
  const logic = mapAssets(script.children.map((c) => c.data).join(''));
  const props = JSON.parse(script.attribs['data-props'] || '{}');
  const title = find(doc, (n) => n.name === 'title')?.children?.[0]?.data || name;

  const out = `// GENERATED from design/${file} by scripts/convert-design.mjs. Do not edit by hand:
// change the design file and run \`npm run convert\`.
/* eslint-disable */
import React from 'react';
import { DCLogic, sx } from '../dc/runtime.js';
${[...ctx.imports].map((i) => `import ${i} from './${i}.jsx';`).join('\n')}
import './${name}.css';
${logic}
Component.prototype.render = function render() {
  const $ = this.renderVals() || {};
  return (<>${mapAssets(jsx)}</>);
};
Component.displayName = ${JSON.stringify(name)};
export const meta = ${JSON.stringify({ title, fonts, preview: props.$preview || null })};
export default Component;
`;
  fs.writeFileSync(path.join(outDir, name + '.jsx'), out);
  fs.writeFileSync(path.join(outDir, name + '.css'), `/* GENERATED from design/${file} <helmet>. */\n` + css.join('\n'));
  return { name, title, fonts };
}

fs.mkdirSync(outDir, { recursive: true });
const files = fs.readdirSync(designDir).filter((f) => f.endsWith('.dc.html'));
for (const f of files) {
  const r = convert(f);
  console.log(`converted ${f} → src/generated/${r.name}.jsx`);
}
