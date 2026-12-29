// Slides output (SLIDES_MODE_ENABLED, off by default). The model writes only a small JSON deck (deck.json); the slides page
// (index.html) is rendered from it here, the same way every time. So every slide has the same fixed 16:9 size, the text is
// always escaped, nothing loads from another host, and the same deck.json can become a PPTX file on the API (backend/lib/slides.js).
// The deck.json format is shared with the API: backend/lib/slidesDeck.js is a byte-for-byte copy of worker/lib/slides/deck.js (a test checks).

export const DECK_FILE = 'deck.json';
export const LAYOUTS = ['title', 'section', 'bullets', 'two_column', 'quote', 'stat', 'chart', 'closing'];
export const CHART_TYPES = ['bar', 'line', 'pie'];
export const THEMES = {
    midnight: { bg: '#0f172a', fg: '#f8fafc', muted: '#94a3b8', accent: '#38bdf8', panel: '#1e293b' },
    paper: { bg: '#fbfaf7', fg: '#1c1917', muted: '#78716c', accent: '#c2410c', panel: '#f0ede6' },
    ocean: { bg: '#062c43', fg: '#f0f9ff', muted: '#9cc9e0', accent: '#2dd4bf', panel: '#0b3d5c' },
    sunset: { bg: '#fff7ed', fg: '#431407', muted: '#9a3412', accent: '#e11d48', panel: '#ffedd5' },
    forest: { bg: '#f3f7f2', fg: '#14281d', muted: '#4d6b57', accent: '#15803d', panel: '#e2ece0' },
    mono: { bg: '#ffffff', fg: '#111111', muted: '#6b6b6b', accent: '#111111', panel: '#f2f2f2' },
};
export const LIMITS = Object.freeze({ minSlides: 3, maxSlides: 20, title: 90, subtitle: 160, bullet: 140, bullets: 6, notes: 1200, quote: 280, by: 80, stat: 24, label: 120, chartPoints: 8, chartLabel: 24, deckTitle: 90 });

const str = (v, max) => (typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim().slice(0, max) : '');
const list = (v, max, each) => (Array.isArray(v) ? v.map((x) => str(x, each)).filter(Boolean).slice(0, max) : []);
const HEX = /^#[0-9a-f]{6}$/i;

function normalizeChart(c) {
    if (!c || typeof c !== 'object') return null;
    const type = CHART_TYPES.includes(c.type) ? c.type : 'bar';
    const labels = Array.isArray(c.labels) ? c.labels.slice(0, LIMITS.chartPoints).map((l) => str(String(l ?? ''), LIMITS.chartLabel)) : [];
    const values = Array.isArray(c.values) ? c.values.slice(0, labels.length).map(Number) : [];
    if (labels.length < 2 || values.length !== labels.length || values.some((v) => !Number.isFinite(v))) return null;
    if (type === 'pie' && values.some((v) => v < 0)) return null;
    return { type, labels, values, unit: str(c.unit, 12) };
}

function normalizeSlide(s) {
    if (!s || typeof s !== 'object') return null;
    const layout = LAYOUTS.includes(s.layout) ? s.layout : 'bullets';
    const out = { layout, title: str(s.title, LIMITS.title) };
    const subtitle = str(s.subtitle, LIMITS.subtitle);
    if (subtitle) out.subtitle = subtitle;
    const notes = str(s.notes, LIMITS.notes);
    if (notes) out.notes = notes;
    if (layout === 'bullets') {
        out.bullets = list(s.bullets, LIMITS.bullets, LIMITS.bullet);
        if (!out.title || !out.bullets.length) return null;
    } else if (layout === 'two_column') {
        const col = (c) => ({ heading: str(c?.heading, LIMITS.title), bullets: list(c?.bullets, LIMITS.bullets, LIMITS.bullet) });
        out.left = col(s.left); out.right = col(s.right);
        if (!out.left.bullets.length || !out.right.bullets.length) return null;
    } else if (layout === 'quote') {
        out.quote = str(s.quote, LIMITS.quote);
        const by = str(s.by, LIMITS.by);
        if (by) out.by = by;
        if (!out.quote) return null;
    } else if (layout === 'stat') {
        out.stat = str(s.stat, LIMITS.stat);
        out.label = str(s.label, LIMITS.label);
        if (!out.stat) return null;
    } else if (layout === 'chart') {
        out.chart = normalizeChart(s.chart);
        if (!out.chart || !out.title) return null;
    } else if (!out.title) {
        return null; // title, section and closing need at least a title
    }
    return out;
}

/** Model JSON -> a deck that renders safely, or null when it is not usable (fewer than 3 usable slides). */
export function normalizeDeck(raw) {
    if (!raw || typeof raw !== 'object' || !Array.isArray(raw.slides)) return null;
    const slides = raw.slides.slice(0, LIMITS.maxSlides).map(normalizeSlide).filter(Boolean);
    if (slides.length < LIMITS.minSlides) return null;
    const theme = Object.hasOwn(THEMES, raw.theme) ? raw.theme : 'midnight';
    const deck = { version: 1, title: str(raw.title, LIMITS.deckTitle) || slides[0].title || 'Slides', theme, slides };
    if (typeof raw.accent === 'string' && HEX.test(raw.accent)) deck.accent = raw.accent.toLowerCase();
    const lang = str(raw.lang, 12);
    if (/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(lang)) deck.lang = lang;
    return deck;
}

/** Reads the first JSON object out of a model reply (a code fence or a sentence around it is ignored). */
export function parseDeckReply(text) {
    const s = String(text ?? '');
    const start = s.indexOf('{');
    const end = s.lastIndexOf('}');
    if (start < 0 || end <= start) return null;
    try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
}

/** The deck stored in a project's files, or null (not a slides project, or unreadable). */
export function deckFromFiles(files) {
    const text = files?.[DECK_FILE];
    if (typeof text !== 'string') return null;
    try { return normalizeDeck(JSON.parse(text)); } catch { return null; }
}

export const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = (n) => (Math.abs(n) >= 1000 ? n.toLocaleString('en-US', { maximumFractionDigits: 1 }) : String(Math.round(n * 100) / 100));
const PREFIX_UNITS = new Set(['$', '€', '£', '¥', '₹', '₩', '₦', 'R$', 'A$', 'C$', 'US$']);
/** A value with its unit, escaped: "$8,000", "62%", "12k", "8,000 dollars". */
export function withUnit(n, unit) {
    const v = fmt(n);
    if (!unit) return v;
    if (PREFIX_UNITS.has(unit)) return esc(unit) + v;
    return /^\p{L}{2,}/u.test(unit) ? `${v} ${esc(unit)}` : v + esc(unit);
}

/** A chart as inline SVG (no script, no outside file). 1000 x 460 drawing area. */
export function chartSvg(chart, colors) {
    const W = 1000, H = 460, pad = { l: 70, r: 20, t: 48, b: 60 };
    const { labels, values, unit } = chart;
    if (chart.type === 'pie') {
        const total = values.reduce((a, b) => a + b, 0) || 1;
        const palette = [colors.accent, colors.fg, colors.muted, '#f59e0b', '#8b5cf6', '#10b981', '#ef4444', '#3b82f6'];
        let a0 = -Math.PI / 2;
        const cx = 260, cy = H / 2, r = 200;
        const parts = values.map((v, i) => {
            const a1 = a0 + (v / total) * Math.PI * 2;
            const large = a1 - a0 > Math.PI ? 1 : 0;
            const p = values.length === 1 || v === total
                ? `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${palette[i % palette.length]}"/>`
                : `<path d="M${cx},${cy} L${(cx + r * Math.cos(a0)).toFixed(1)},${(cy + r * Math.sin(a0)).toFixed(1)} A${r},${r} 0 ${large} 1 ${(cx + r * Math.cos(a1)).toFixed(1)},${(cy + r * Math.sin(a1)).toFixed(1)} Z" fill="${palette[i % palette.length]}" stroke="${colors.bg}" stroke-width="3"/>`;
            a0 = a1;
            return p;
        }).join('');
        const legend = labels.map((l, i) => `<rect x="540" y="${60 + i * 46}" width="26" height="26" rx="4" fill="${palette[i % palette.length]}"/><text x="580" y="${81 + i * 46}" font-size="26" fill="${colors.fg}">${esc(l)} · ${withUnit(values[i], unit)}</text>`).join('');
        return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${parts}${legend}</svg>`;
    }
    const max = Math.max(0, ...values), min = Math.min(0, ...values);
    const span = max - min || 1;
    const x0 = pad.l, x1 = W - pad.r, y0 = pad.t, y1 = H - pad.b;
    const y = (v) => y1 - ((v - min) / span) * (y1 - y0);
    const step = (x1 - x0) / labels.length;
    const axis = `<line x1="${x0}" y1="${y(0).toFixed(1)}" x2="${x1}" y2="${y(0).toFixed(1)}" stroke="${colors.muted}" stroke-width="2"/>`;
    const names = labels.map((l, i) => `<text x="${(x0 + step * (i + 0.5)).toFixed(1)}" y="${H - 22}" font-size="24" text-anchor="middle" fill="${colors.muted}">${esc(l)}</text>`).join('');
    let marks;
    if (chart.type === 'line') {
        const pts = values.map((v, i) => `${(x0 + step * (i + 0.5)).toFixed(1)},${y(v).toFixed(1)}`);
        marks = `<polyline points="${pts.join(' ')}" fill="none" stroke="${colors.accent}" stroke-width="6" stroke-linejoin="round" stroke-linecap="round"/>`
            + values.map((v, i) => `<circle cx="${(x0 + step * (i + 0.5)).toFixed(1)}" cy="${y(v).toFixed(1)}" r="9" fill="${colors.accent}"/><text x="${(x0 + step * (i + 0.5)).toFixed(1)}" y="${(y(v) - 20).toFixed(1)}" font-size="22" text-anchor="middle" fill="${colors.fg}">${withUnit(v, unit)}</text>`).join('');
    } else {
        const bw = step * 0.6;
        marks = values.map((v, i) => {
            const top = Math.min(y(v), y(0)), h = Math.abs(y(v) - y(0));
            const bx = x0 + step * i + (step - bw) / 2;
            return `<rect x="${bx.toFixed(1)}" y="${top.toFixed(1)}" width="${bw.toFixed(1)}" height="${Math.max(h, 1).toFixed(1)}" rx="6" fill="${colors.accent}"/><text x="${(bx + bw / 2).toFixed(1)}" y="${(v >= 0 ? top - 12 : top + h + 30).toFixed(1)}" font-size="22" text-anchor="middle" fill="${colors.fg}">${withUnit(v, unit)}</text>`;
        }).join('');
    }
    return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img">${axis}${marks}${names}</svg>`;
}

const ul = (items) => `<ul>${items.map((b) => `<li>${esc(b)}</li>`).join('')}</ul>`;

function slideBody(s, colors) {
    const t = s.title ? `<h2>${esc(s.title)}</h2>` : '';
    const sub = s.subtitle ? `<p class="sub">${esc(s.subtitle)}</p>` : '';
    switch (s.layout) {
        case 'title': return `<div class="center"><h1>${esc(s.title)}</h1>${sub}</div>`;
        case 'section': return `<div class="center"><div class="bar"></div><h1>${esc(s.title)}</h1>${sub}</div>`;
        case 'closing': return `<div class="center"><h1>${esc(s.title)}</h1>${sub}</div>`;
        case 'bullets': return `${t}${sub}${ul(s.bullets)}`;
        case 'two_column': return `${t}${sub}<div class="cols"><div class="col">${s.left.heading ? `<h3>${esc(s.left.heading)}</h3>` : ''}${ul(s.left.bullets)}</div><div class="col">${s.right.heading ? `<h3>${esc(s.right.heading)}</h3>` : ''}${ul(s.right.bullets)}</div></div>`;
        case 'quote': return `<div class="center"><blockquote>${esc(s.quote)}</blockquote>${s.by ? `<p class="by">${esc(s.by)}</p>` : ''}</div>`;
        case 'stat': return `<div class="center">${t}<div class="stat">${esc(s.stat)}</div>${s.label ? `<p class="sub">${esc(s.label)}</p>` : ''}</div>`;
        case 'chart': return `${t}${sub}${chartSvg(s.chart, colors)}`;
        default: return t;
    }
}

const RUNTIME = `(()=>{const d=document,S=[...d.querySelectorAll('.slide')],N=S.length,st=d.getElementById('stage'),c=d.getElementById('count'),nt=d.getElementById('notes');let i=0;
const h=parseInt((location.hash.match(/\\d+/)||[1])[0],10);if(h>=1&&h<=N)i=h-1;
function fit(){const s=Math.min(innerWidth/1280,(innerHeight-(d.body.classList.contains('shownotes')?160:0))/720);st.style.transform='scale('+s+')';}
function show(n){i=Math.max(0,Math.min(N-1,n));S.forEach((e,k)=>e.classList.toggle('on',k===i));c.textContent=(i+1)+' / '+N;nt.textContent=S[i].dataset.notes||'';d.getElementById('prog').style.width=((i+1)/N*100)+'%';history.replaceState(null,'','#'+(i+1));}
d.addEventListener('keydown',e=>{if(['ArrowRight','PageDown',' ','Enter'].includes(e.key)){e.preventDefault();show(i+1);}else if(['ArrowLeft','PageUp','Backspace'].includes(e.key)){e.preventDefault();show(i-1);}else if(e.key==='Home')show(0);else if(e.key==='End')show(N-1);else if(e.key==='n'||e.key==='N'){d.body.classList.toggle('shownotes');fit();}else if(e.key==='f'||e.key==='F'){d.fullscreenElement?d.exitFullscreen():d.documentElement.requestFullscreen&&d.documentElement.requestFullscreen();}});
d.getElementById('prev').onclick=()=>show(i-1);d.getElementById('next').onclick=()=>show(i+1);d.getElementById('tnotes').onclick=()=>{d.body.classList.toggle('shownotes');fit();};
d.getElementById('full').onclick=()=>{d.fullscreenElement?d.exitFullscreen():d.documentElement.requestFullscreen&&d.documentElement.requestFullscreen();};
let x=null;d.addEventListener('touchstart',e=>{x=e.touches[0].clientX;},{passive:true});d.addEventListener('touchend',e=>{if(x===null)return;const dx=e.changedTouches[0].clientX-x;if(Math.abs(dx)>40)show(i+(dx<0?1:-1));x=null;});
addEventListener('resize',fit);fit();show(i);})();`;

/** The slides page for a deck: one self-contained HTML file (styles and the small navigation script inline). */
export function renderDeckHtml(deck) {
    const base = THEMES[deck.theme] || THEMES.midnight;
    const colors = { ...base, ...(deck.accent && { accent: deck.accent }) };
    const slides = deck.slides.map((s, k) => `<section class="slide l-${s.layout}" data-notes="${esc(s.notes || '')}" aria-label="${k + 1}">${slideBody(s, colors)}</section>`).join('\n');
    return `<!DOCTYPE html>
<html lang="${esc(deck.lang || 'en')}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="vibebuild-slides/1">
<title>${esc(deck.title)}</title>
<style>
:root{--bg:${colors.bg};--fg:${colors.fg};--muted:${colors.muted};--accent:${colors.accent};--panel:${colors.panel}}
*{box-sizing:border-box;margin:0;padding:0}
html,body{height:100%;background:#000;overflow:hidden;font-family:system-ui,-apple-system,"Segoe UI",Roboto,"Noto Sans",sans-serif}
#wrap{position:fixed;inset:0;display:flex;align-items:center;justify-content:center}
body.shownotes #wrap{bottom:160px}
#stage{width:1280px;height:720px;flex:none;position:relative;transform-origin:center center}
.slide{position:absolute;inset:0;background:var(--bg);color:var(--fg);padding:72px 96px;display:none;flex-direction:column;overflow:hidden}
.slide.on{display:flex}
.center{flex:1;display:flex;flex-direction:column;justify-content:center;align-items:flex-start;gap:24px}
.l-title .center,.l-closing .center,.l-quote .center,.l-stat .center{align-items:center;text-align:center}
h1{font-size:72px;line-height:1.08;font-weight:800;letter-spacing:-0.02em;max-width:1080px}
h2{font-size:48px;line-height:1.15;font-weight:750;margin-bottom:28px;max-width:1088px}
h3{font-size:30px;color:var(--accent);margin-bottom:16px}
.sub{font-size:28px;color:var(--muted);line-height:1.35;max-width:1000px;margin-bottom:20px}
ul{list-style:none;display:flex;flex-direction:column;gap:20px}
li{font-size:30px;line-height:1.3;padding-left:40px;position:relative}
li::before{content:"";position:absolute;left:0;top:13px;width:14px;height:14px;border-radius:3px;background:var(--accent)}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:40px;flex:1}
.col{background:var(--panel);border-radius:18px;padding:32px}
.col li{font-size:26px}
blockquote{font-size:50px;line-height:1.25;font-weight:650;max-width:1000px}
blockquote::before{content:"\\201C";color:var(--accent)}blockquote::after{content:"\\201D";color:var(--accent)}
.by{font-size:28px;color:var(--muted)}
.stat{font-size:180px;line-height:1;font-weight:850;color:var(--accent);letter-spacing:-0.03em}
.bar{width:120px;height:10px;border-radius:5px;background:var(--accent)}
.chart{width:100%;flex:1;min-height:0}
.l-title{background:linear-gradient(135deg,var(--bg) 60%,var(--panel))}
#ui{position:fixed;left:0;right:0;bottom:0;display:flex;align-items:center;justify-content:center;gap:10px;padding:8px;opacity:.25;transition:opacity .2s}
#ui:hover,#ui:focus-within{opacity:1}
#ui button{background:rgba(255,255,255,.14);color:#fff;border:0;border-radius:8px;min-width:40px;height:36px;font-size:18px;cursor:pointer}
#count{color:#fff;font-size:15px;min-width:64px;text-align:center;font-variant-numeric:tabular-nums}
#prog{position:fixed;left:0;top:0;height:4px;background:var(--accent);transition:width .2s}
#notes{display:none;position:fixed;left:0;right:0;bottom:52px;height:108px;overflow:auto;background:#111;color:#e5e5e5;font-size:17px;line-height:1.45;padding:12px 20px}
body.shownotes #notes{display:block}
@media print{@page{size:1280px 720px;margin:0}html,body{background:none;overflow:visible;height:auto}#wrap{position:static;display:block}#stage{transform:none!important;width:auto;height:auto}
.slide{position:relative;display:flex!important;width:1280px;height:720px;page-break-after:always;break-after:page;-webkit-print-color-adjust:exact;print-color-adjust:exact}#ui,#prog,#notes{display:none!important}}
</style>
</head>
<body>
<div id="prog"></div>
<div id="wrap"><div id="stage">
${slides}
</div></div>
<div id="notes" aria-live="polite"></div>
<div id="ui"><button id="prev" aria-label="Previous slide">&#8249;</button><span id="count"></span><button id="next" aria-label="Next slide">&#8250;</button><button id="tnotes" aria-label="Speaker notes">&#9776;</button><button id="full" aria-label="Full screen">&#9974;</button></div>
<script>${RUNTIME}</script>
</body>
</html>
`;
}

/** The files a slides project holds: the deck (source of truth for edits and PPTX) and the page rendered from it. */
export function deckFiles(deck) {
    return { [DECK_FILE]: JSON.stringify(deck, null, 2) + '\n', 'index.html': renderDeckHtml(deck) };
}
