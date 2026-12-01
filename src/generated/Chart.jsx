// GENERATED from design/Chart.dc.html by scripts/convert-design.mjs. Do not edit by hand:
// change the design file and run `npm run convert`.
/* eslint-disable */
import React from 'react';
import { DCLogic, sx } from '../dc/runtime.js';

import './Chart.css';

const CT = {
  light: { series: '#20232B', fill: 'rgba(32,35,43,0.06)', grid: '#ECEDF0', sub: '#686E79', ink: '#20232B', track: '#F0F1F3', tip: '#FFFFFF', tipLine: '#E8E9EC', bar: '#414650', barHi: '#20232B', ring: '#FFFFFF' },
  dark: { series: '#E8E9EC', fill: 'rgba(232,233,236,0.07)', grid: '#30353F', sub: '#9298A2', ink: '#EEEFF1', track: '#2F343E', tip: '#2F343E', tipLine: '#4A505B', bar: '#A9AEB7', barHi: '#EEEFF1', ring: '#262A33' }
};
class Component extends DCLogic {
  constructor(p) { super(p); this.state = { hi: null }; }
  renderVals() {
    const kind = this.props.kind || 'line';
    const data = this.props.data || { points: Array.from({ length: 30 }, (_, i) => ({ x: 'Day ' + (i + 1), y: Math.round(40 + 20 * Math.sin(i / 4) + i) })), unit: 'sample', theme: 'light' };
    const C = CT[data.theme] || CT.light, pts = data.points || [], n = pts.length || 1, compact = !!data.compact;
    const H = compact ? 120 : 180;
    const max0 = Math.max(1, ...pts.map((p) => p.y)), mag = Math.pow(10, Math.floor(Math.log10(max0))), step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((v) => max0 / v <= 4) || mag * 10;
    const max = Math.ceil(max0 / step) * step, ticks = []; for (let v = max; v >= 0; v -= step) ticks.push(v);
    const fmt = (v) => v >= 10000 ? Math.round(v / 1000) + 'k' : v >= 1000 ? (Math.round(v / 100) / 10) + 'k' : String(Math.round(v * 10) / 10);
    const X = (i) => n === 1 ? 500 : i / (n - 1) * 1000, Y = (v) => 200 - v / max * 200;
    const line = pts.map((p, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p.y).toFixed(1)).join(' ');
    const area = pts.length ? line + ' L1000 200 L0 200 Z' : '';
    const hi = this.state.hi != null && this.state.hi < n ? this.state.hi : null;
    const hp = hi != null ? pts[hi] : null, leftPct = hi != null ? (kind === 'bar' ? (hi + 0.5) / n * 100 : X(hi) / 10) : 0;
    const bars = pts.map((p, i) => ({ style: 'flex: 1 1 0; min-width: 1px; align-self: flex-end; height: ' + Math.max(p.y ? 1.5 : 0, p.y / max * 100) + '%; border-radius: ' + (n > 45 ? 2 : 4) + 'px ' + (n > 45 ? 2 : 4) + 'px 0 0; background: ' + (i === hi ? C.barHi : C.bar) }));
    const hmax = Math.max(1, ...pts.map((p) => p.y)), unit = data.unit || '';
    const total = pts.reduce((t, p) => t + p.y, 0);
    return {
      C, isPlot: kind !== 'hbar', isLine: kind === 'line', isBar: kind === 'bar', isH: kind === 'hbar',
      yTicks: ticks.map(fmt), grid: ticks.map(() => 'display: block; height: 1px; background: ' + C.grid),
      yAxisStyle: 'height: ' + H + 'px; display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; min-width: 28px; margin-top: -5px; padding-bottom: 0',
      plotStyle: 'position: relative; height: ' + H + 'px',
      barRowStyle: 'position: absolute; inset: 0; display: flex; align-items: flex-end; gap: ' + (n > 45 ? 1 : 2) + 'px',
      line, area, bars,
      hits: pts.map((_, i) => ({ enter: () => this.setState({ hi: i }) })), leave: () => this.setState({ hi: null }),
      hasHover: hp != null, tipX: hp ? hp.x : '', tipY: hp ? (Math.round(hp.y * 10) / 10).toLocaleString('en-GB') + ' ' + unit : '',
      tipStyle: 'position: absolute; top: -6px; left: ' + leftPct + '%; transform: translate(' + (leftPct > 70 ? '-105%' : '8px') + ', 0); background: ' + C.tip + '; border: 1px solid ' + C.tipLine + '; border-radius: 8px; padding: 6px 10px; display: flex; flex-direction: column; gap: 1px; pointer-events: none; white-space: nowrap; box-shadow: 0 4px 12px rgba(20,22,28,0.12); z-index: 2',
      crossStyle: 'position: absolute; top: 0; bottom: 0; left: ' + leftPct + '%; width: 1px; background: ' + C.sub + '; opacity: 0.5; pointer-events: none',
      dotStyle: hp ? 'position: absolute; left: ' + leftPct + '%; top: ' + (Y(hp.y) / 200 * 100) + '%; width: 10px; height: 10px; margin: -5px 0 0 -5px; border-radius: 5px; background: ' + C.series + '; box-shadow: 0 0 0 2px ' + C.ring + '; pointer-events: none' : '',
      xFirst: pts[0] ? pts[0].x : '', xMid: pts[Math.floor(n / 2)] ? pts[Math.floor(n / 2)].x : '', xLast: pts[n - 1] ? pts[n - 1].x : '',
      aria: (kind === 'line' ? 'Line chart' : 'Bar chart') + ' of ' + unit + ' from ' + (pts[0] ? pts[0].x : '') + ' to ' + (pts[n - 1] ? pts[n - 1].x : '') + '. Latest ' + (pts[n - 1] ? Math.round(pts[n - 1].y) : 0) + ', total ' + Math.round(total) + '.',
      rows: pts.map((p) => ({ x: p.x, v: Math.round(p.y).toLocaleString('en-GB') + (unit === '%' ? '%' : ''), aria: p.x + ': ' + Math.round(p.y) + ' ' + unit, bar: 'display: block; height: 14px; border-radius: 4px; width: ' + (p.y / hmax * 100) + '%; background: ' + C.bar }))
    };
  }
}

Component.prototype.render = function render() {
  const $ = this.renderVals() || {};
  return (<><div style={sx(`position: relative; width: 100%; font-family: 'Plus Jakarta Sans', system-ui, sans-serif; color: ${$?.C?.sub ?? ""}`)}>{" "}{$?.isPlot ? (<><div style={{"display":"flex","gap":"8px"}}><div aria-hidden={"true"} style={sx($?.yAxisStyle)}>{($?.yTicks || []).map((t, $index) => (<React.Fragment key={$index}><span style={{"fontSize":"11px","fontVariantNumeric":"tabular-nums","lineHeight":"1"}}>{t}</span></React.Fragment>))}</div>{" "}<div style={{"position":"relative","flexGrow":"1","minWidth":"0"}}><div role={"img"} aria-label={$?.aria} style={sx($?.plotStyle)}><span aria-hidden={"true"} style={{"position":"absolute","inset":"0","display":"flex","flexDirection":"column","justifyContent":"space-between"}}>{($?.grid || []).map((g, $index) => (<React.Fragment key={$index}><span style={sx(g)}></span></React.Fragment>))}</span>{" "}{$?.isLine ? (<><svg viewBox={"0 0 1000 200"} preserveAspectRatio={"none"} width={"100%"} height={"100%"} aria-hidden={"true"} style={{"position":"absolute","inset":"0","overflow":"visible"}}><path d={$?.area} fill={$?.C?.fill} stroke={"none"}></path><path d={$?.line} fill={"none"} stroke={$?.C?.series} strokeWidth={"2"} strokeLinejoin={"round"} strokeLinecap={"round"} vectorEffect={"non-scaling-stroke"}></path></svg>{" "}{$?.hasHover ? (<><span aria-hidden={"true"} style={sx($?.crossStyle)}></span><span aria-hidden={"true"} style={sx($?.dotStyle)}></span></>) : null}</>) : null}{" "}{$?.isBar ? (<><div aria-hidden={"true"} style={sx($?.barRowStyle)}>{($?.bars || []).map((b, $index) => (<React.Fragment key={$index}><span style={sx(b?.style)}></span></React.Fragment>))}</div></>) : null}{" "}<div style={{"position":"absolute","inset":"0","display":"flex"}} onMouseLeave={$?.leave}>{($?.hits || []).map((h, $index) => (<React.Fragment key={$index}><span onMouseEnter={h?.enter} style={{"flex":"1 1 0","height":"100%"}}></span></React.Fragment>))}</div>{" "}{$?.hasHover ? (<><div role={"status"} style={sx($?.tipStyle)}><span style={sx(`font-size: 11px; color: ${$?.C?.sub ?? ""}`)}>{$?.tipX}</span><span style={sx(`font-size: 13px; font-weight: 700; color: ${$?.C?.ink ?? ""}; font-variant-numeric: tabular-nums`)}>{$?.tipY}</span></div></>) : null}</div>{" "}<div aria-hidden={"true"} style={{"display":"flex","justifyContent":"space-between","marginTop":"8px","fontSize":"11px"}}><span>{$?.xFirst}</span><span>{$?.xMid}</span><span>{$?.xLast}</span></div></div></div></>) : null}{" "}{" "}{$?.isH ? (<><div role={"list"} style={{"display":"flex","flexDirection":"column","gap":"10px"}}>{($?.rows || []).map((r, $index) => (<React.Fragment key={$index}><div role={"listitem"} aria-label={r?.aria} style={{"display":"grid","gridTemplateColumns":"88px minmax(0, 1fr) 64px","alignItems":"center","gap":"10px"}}><span style={sx(`font-size: 13px; font-weight: 600; color: ${$?.C?.ink ?? ""}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis`)}>{r?.x}</span>{" "}<span style={sx(`height: 14px; display: block; border-radius: 4px; background: ${$?.C?.track ?? ""}`)}><span style={sx(r?.bar)}></span></span>{" "}<span style={sx(`font-size: 12px; text-align: right; font-variant-numeric: tabular-nums; color: ${$?.C?.ink ?? ""}`)}>{r?.v}</span></div></React.Fragment>))}</div></>) : null}</div></>);
};
Component.displayName = "Chart";
export const meta = {"title":"Chart","fonts":[],"preview":{"width":560,"height":232}};
export default Component;
