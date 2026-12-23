import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as hb from 'harfbuzzjs';
import subsetFont from 'subset-font';
import * as simpleIcons from 'simple-icons';
import { tracePortrait } from './portrait.mjs';
import { validateData } from './fetch.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CONFIG_PATH = path.join(__dirname, 'config.json');
const DATA_PATH = path.join(__dirname, 'data', 'github.json');
const CARDS_DIR = path.join(__dirname, 'cards');
const README_PATH = path.join(ROOT_DIR, 'README.md');

const ARCHIVO_WOFF2 = path.join(
  ROOT_DIR,
  'node_modules/@fontsource-variable/archivo/files/archivo-latin-wght-normal.woff2'
);
const JETBRAINS_WOFF2 = path.join(
  ROOT_DIR,
  'node_modules/@fontsource-variable/jetbrains-mono/files/jetbrains-mono-latin-wght-normal.woff2'
);

const FULL_W = 1280;
const HALF_W = 630;

function escapeXml(str) {
  return String(str ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function escapeAttr(str) {
  return escapeXml(str);
}

function formatDateReadable(date = new Date()) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC'
  }).format(date);
}

/**
 * Load Archivo and JetBrains Mono font buffers once.
 */
async function loadFontEngine() {
  const archivoWoff2 = await fs.readFile(ARCHIVO_WOFF2);
  const jetbrainsWoff2 = await fs.readFile(JETBRAINS_WOFF2);

  // Convert Archivo WOFF2 to TrueType SFNT for HarfBuzz shaping.
  const archivoTtf = await subsetFont(archivoWoff2, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,!?@:/-_|×&()[]{}+#%\'"—–', {
    targetFormat: 'truetype'
  });

  const blob = new hb.Blob(archivoTtf.buffer.slice(archivoTtf.byteOffset, archivoTtf.byteOffset + archivoTtf.byteLength));
  const face = new hb.Face(blob);
  const font = new hb.Font(face);
  if (typeof font.setVariations === 'function' && typeof hb.Variation === 'function') {
    font.setVariations([new hb.Variation('wght', 760)]);
  }
  const upem = face.upem || 1000;

  const subsetCache = new Map();

  async function getEmbeddedFontCss(textSample) {
    const uniqueChars = [...new Set(textSample + 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .,!?@:/-_|&()[]#%+-×')].sort().join('');
    if (subsetCache.has(uniqueChars)) return subsetCache.get(uniqueChars);

    const [aSub, jSub] = await Promise.all([
      subsetFont(archivoWoff2, uniqueChars, { targetFormat: 'woff2' }),
      subsetFont(jetbrainsWoff2, uniqueChars, { targetFormat: 'woff2' })
    ]);

    const css = [
      `@font-face{font-family:'ArchivoSubset';font-style:normal;font-weight:100 900;src:url('data:font/woff2;base64,${aSub.toString('base64')}') format('woff2');}`,
      `@font-face{font-family:'JetBrainsSubset';font-style:normal;font-weight:100 900;src:url('data:font/woff2;base64,${jSub.toString('base64')}') format('woff2');}`
    ].join('');
    subsetCache.set(uniqueChars, css);
    return css;
  }

  /**
   * Shape text into individual SVG outline path descriptors using HarfBuzz + Archivo 760.
   */
  function textToGlyphPaths(text, { fontSize = 56, letterSpacing = 1.5, x = 0, y = 0, align = 'left' } = {}) {
    const buffer = new hb.Buffer();
    buffer.addText(text);
    buffer.guessSegmentProperties();
    hb.shape(font, buffer);

    const infos = buffer.getGlyphInfos();
    const positions = buffer.getGlyphPositions();
    const scale = fontSize / upem;

    let totalAdvance = 0;
    for (let i = 0; i < positions.length; i++) {
      totalAdvance += positions[i].xAdvance * scale;
      if (i < positions.length - 1) totalAdvance += letterSpacing;
    }

    let startX = x;
    if (align === 'center') startX = x - totalAdvance / 2;
    else if (align === 'right') startX = x - totalAdvance;

    let cursorX = startX;
    let cursorY = y;
    const glyphs = [];

    for (let i = 0; i < infos.length; i++) {
      const gid = infos[i].codepoint;
      const pos = positions[i];
      const rawPath = font.glyphToPath(gid);
      const gx = cursorX + pos.xOffset * scale;
      const gy = cursorY - pos.yOffset * scale;
      if (rawPath && rawPath.trim().length > 0) {
        glyphs.push({
          d: rawPath,
          transform: `translate(${gx.toFixed(2)},${gy.toFixed(2)}) scale(${scale.toFixed(5)},${(-scale).toFixed(5)})`,
          char: text[infos[i].cluster] || '',
          index: i
        });
      }
      cursorX += pos.xAdvance * scale + letterSpacing;
      cursorY -= pos.yAdvance * scale;
    }

    if (typeof buffer.destroy === 'function') buffer.destroy();
    return { glyphs, width: totalAdvance };
  }

  return { getEmbeddedFontCss, textToGlyphPaths };
}

/**
 * Resolve a Simple Icons path by slug, or return a clean recognizable fallback line icon.
 */
function getSimpleIconPath(slug) {
  const key = 'si' + slug.charAt(0).toUpperCase() + slug.slice(1);
  const icon = simpleIcons[key];
  if (icon && icon.path) return icon.path;

  // Clean geometric fallback icon (24x24 viewBox)
  const fallbacks = {
    css: 'M4 3l1.6 15.2L12 21l6.4-2.8L20 3H4zm12.4 5.2H9.6l.2 2.2h6.4l-.6 6.2L12 18l-3.6-1.4-.2-2.6h2.1l.1 1.2 1.6.6 1.6-.6.2-2.2H7.9l-.5-6.6h9.2l-.2 1.8z',
    maildotru: 'M3 5h18v14H3V5zm2 2l7 5 7-5H5zm0 2v8h14V9l-7 5-7-5z'
  };
  return fallbacks[slug] || 'M4 4h16v16H4V4zm3 3v10h10V7H7z';
}

/**
 * Build deterministic CSS keyframes for a tube draw -> hold -> switch-off loop.
 */
function makeTubeKeyframes(name, startPct, drawEndPct, offPct, offEndPct, targetOpacity = 1) {
  const s = Math.max(0, Math.min(96, startPct));
  const e = Math.max(s + 0.5, Math.min(offPct - 0.5, drawEndPct));
  const preS = Math.max(0, s - 0.1).toFixed(2);
  return `
@keyframes ${name} {
  0%, ${preS}% { stroke-dashoffset: 1; opacity: 0; }
  ${s.toFixed(2)}% { stroke-dashoffset: 1; opacity: ${targetOpacity}; }
  ${e.toFixed(2)}%, ${offPct.toFixed(2)}% { stroke-dashoffset: 0; opacity: ${targetOpacity}; }
  ${offEndPct.toFixed(2)}%, 100% { stroke-dashoffset: 1; opacity: 0; }
}`;
}

function makeFadeKeyframes(name, startPct, endPct, offPct, offEndPct, targetOpacity = 1) {
  const s = Math.max(0, Math.min(96, startPct));
  const e = Math.max(s + 0.5, Math.min(offPct - 0.5, endPct));
  return `
@keyframes ${name} {
  0%, ${s.toFixed(2)}% { opacity: 0; }
  ${e.toFixed(2)}%, ${offPct.toFixed(2)}% { opacity: ${targetOpacity}; }
  ${offEndPct.toFixed(2)}%, 100% { opacity: 0; }
}`;
}

function getOffEndPct(duration, offAt) {
  const offWindowPct = (0.5 / duration) * 100;
  return Math.min(99.5, offAt + offWindowPct);
}

/**
 * Wrap SVG document with embedded font subsets, single glow filter (dark mode only),
 * reduced-motion rules, and crisp architectural card frame.
 */
function wrapSvg({ width, height, title, mode, palette, fontCss, css, tubeContent, baseContent, overlayContent }) {
  const hasGlow = mode === 'dark' && palette.glow;
  const glowFilterDef = hasGlow
    ? `<filter id="neon-glow" filterUnits="userSpaceOnUse" x="0" y="0" width="${width}" height="${height}">
      <feGaussianBlur in="SourceGraphic" stdDeviation="3.4" result="blur"/>
      <feMerge>
        <feMergeNode in="blur"/>
        <feMergeNode in="blur"/>
        <feMergeNode in="SourceGraphic"/>
      </feMerge>
    </filter>`
    : '';

  const tubeGroupAttr = hasGlow ? ' filter="url(#neon-glow)"' : '';

  const bgPattern = mode === 'dark'
    ? `<pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
        <path d="M 32 0 L 0 0 0 32" fill="none" stroke="${palette.faint}" stroke-width="0.6" opacity="0.45"/>
      </pattern>`
    : `<pattern id="grid" width="32" height="32" patternUnits="userSpaceOnUse">
        <path d="M 32 0 L 0 0 0 32" fill="none" stroke="${palette.faint}" stroke-width="0.6" opacity="0.55"/>
      </pattern>`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeAttr(title)}">
  <title>${escapeXml(title)}</title>
  <defs>
    ${bgPattern}
    ${glowFilterDef}
  </defs>
  <style>
    ${fontCss}
    svg { font-family: 'JetBrainsSubset', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .mono { font-family: 'JetBrainsSubset', ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .display { font-family: 'ArchivoSubset', system-ui, sans-serif; }
    .tube { fill: none; stroke-linecap: round; stroke-linejoin: round; stroke-dasharray: 1 1; }
    ${css}
    @media (prefers-reduced-motion: reduce) {
      * {
        animation: none !important;
        transition: none !important;
      }
      .tube, .static-reveal, .glyph-fill {
        stroke-dashoffset: 0 !important;
        opacity: 1 !important;
      }
      .pulse-beam {
        opacity: 0 !important;
      }
    }
  </style>
  <rect x="0.75" y="0.75" width="${width - 1.5}" height="${height - 1.5}" rx="12" fill="${palette.card}" stroke="${palette.cardEdge}" stroke-width="1.5"/>
  <rect x="1.5" y="1.5" width="${width - 3}" height="${height - 3}" rx="11" fill="url(#grid)"/>
  <!-- Corner architectural ticks -->
  <path d="M 16 12 H 26 M 12 16 V 26" stroke="${palette.cardEdge}" stroke-width="1.2" fill="none"/>
  <path d="M ${width - 16} 12 H ${width - 26} M ${width - 12} 16 V 26" stroke="${palette.cardEdge}" stroke-width="1.2" fill="none"/>
  <path d="M 16 ${height - 12} H 26 M 12 ${height - 16} V ${height - 26}" stroke="${palette.cardEdge}" stroke-width="1.2" fill="none"/>
  <path d="M ${width - 16} ${height - 12} H ${width - 26} M ${width - 12} ${height - 16} V ${height - 26}" stroke="${palette.cardEdge}" stroke-width="1.2" fill="none"/>
  <g>${baseContent || ''}</g>
  <g${tubeGroupAttr}>${tubeContent || ''}</g>
  <g>${overlayContent || ''}</g>
</svg>
`;
}

/**
 * Render tube-lettered glyphs with sequential draw, optional soft lime fill,
 * and thin pearl core in dark mode.
 */
function renderTubeLetters({
  glyphs,
  prefix,
  duration,
  offAt,
  startPct = 4,
  spreadPct = 36,
  strokeWidth = 2.0,
  coreWidth = 0.75,
  palette,
  mode,
  fillAfter = false
}) {
  const offEnd = getOffEndPct(duration, offAt);
  const cssParts = [];
  const tubeParts = [];
  const fillParts = [];

  const n = Math.max(1, glyphs.length);
  const perLetter = spreadPct / n;
  const strokeColor = mode === 'dark' ? palette.accent : palette.accent;
  const coreColor = palette.neonCore;

  glyphs.forEach((g, idx) => {
    const s = startPct + idx * perLetter * 0.72;
    const e = s + Math.max(7, perLetter * 1.45);
    const kName = `${prefix}_g_${idx}`;
    cssParts.push(makeTubeKeyframes(kName, s, e, offAt, offEnd, 1));
    cssParts.push(`.${kName} { animation: ${kName} ${duration}s ease-in-out infinite; }`);

    tubeParts.push(
      `<g transform="${g.transform}">` +
      `<path class="tube ${kName}" pathLength="1" d="${g.d}" stroke="${strokeColor}" stroke-width="${(strokeWidth / Number(g.transform.match(/scale\(([^,]+)/)?.[1] || 0.06)).toFixed(1)}"/>` +
      (mode === 'dark' && coreWidth > 0
        ? `<path class="tube ${kName}" pathLength="1" d="${g.d}" stroke="${coreColor}" stroke-width="${(coreWidth / Number(g.transform.match(/scale\(([^,]+)/)?.[1] || 0.06)).toFixed(1)}"/>`
        : '') +
      `</g>`
    );

    if (fillAfter) {
      const fName = `${prefix}_gf_${idx}`;
      const fs = Math.min(offAt - 2, s + 10);
      const fe = Math.min(offAt - 0.8, e + 12);
      cssParts.push(makeFadeKeyframes(fName, fs, fe, offAt, offEnd, mode === 'dark' ? 0.16 : 0.22));
      cssParts.push(`.${fName} { animation: ${fName} ${duration}s ease-in-out infinite; }`);
      fillParts.push(
        `<g transform="${g.transform}"><path class="glyph-fill ${fName}" d="${g.d}" fill="${palette.accent}"/></g>`
      );
    }
  });

  return {
    css: cssParts.join('\n'),
    tubes: tubeParts.join('\n'),
    fills: fillParts.join('\n')
  };
}

function buildSampleGitHubData() {
  // Deterministic clearly-labeled sample data for local layout preview ONLY.
  const weeks = [];
  const start = new Date('2025-12-28T00:00:00Z');
  for (let w = 0; w < 52; w++) {
    const contributionDays = [];
    for (let d = 0; d < 7; d++) {
      const cur = new Date(start.getTime() + (w * 7 + d) * 86400000);
      const seed = (w * 13 + d * 7 + (w % 5) * 3) % 11;
      const count = seed < 4 ? 0 : seed < 7 ? 1 : seed < 9 ? 3 : 6;
      contributionDays.push({
        date: cur.toISOString().slice(0, 10),
        contributionCount: count,
        weekday: d
      });
    }
    weeks.push({ firstDay: contributionDays[0].date, contributionDays });
  }
  return {
    source: 'sample-layout-only',
    isSample: true,
    login: 'SuvroKayal',
    fetchedAt: null,
    stats: {
      totalContributions: 412,
      commits: 284,
      restrictedContributions: 0,
      pullRequests: 24,
      issues: 18,
      stars: 16,
      repositories: 12,
      followers: 8
    },
    streaks: {
      current: { count: 4, start: '2026-12-19', end: '2026-12-22' },
      longest: { count: 14, start: '2026-04-06', end: '2026-04-19' }
    },
    languages: [
      { name: 'Python', size: 42000, percent: 38.2, color: '#3572A5' },
      { name: 'TypeScript', size: 28000, percent: 25.5, color: '#3178C6' },
      { name: 'JavaScript', size: 19500, percent: 17.7, color: '#F1E05A' },
      { name: 'C++', size: 12500, percent: 11.4, color: '#F34B7D' },
      { name: 'HTML', size: 7900, percent: 7.2, color: '#E34C26' }
    ],
    calendar: {
      totalContributions: 412,
      rangeStart: weeks[0].contributionDays[0].date,
      rangeEnd: weeks[51].contributionDays[6].date,
      weeks
    }
  };
}

async function loadGitHubData(config) {
  try {
    const raw = await fs.readFile(DATA_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    if (validateData(parsed)) {
      return { ...parsed, isSample: false };
    }
  } catch {
    // Cache not available yet.
  }

  if (config.display?.allowSampleDataFallback) {
    return buildSampleGitHubData();
  }
  return null;
}

function renderStatusBadge(width, label, palette) {
  const bw = Math.max(120, label.length * 7.8 + 24);
  return `<g transform="translate(${(width - bw - 24).toFixed(1)}, 18)">
    <rect width="${bw.toFixed(1)}" height="22" rx="4" fill="${palette.secondaryBackground}" stroke="${palette.accent}" stroke-width="1"/>
    <text x="${(bw / 2).toFixed(1)}" y="15" text-anchor="middle" fill="${palette.accent}" font-size="9.5" font-weight="600" letter-spacing="0.1em">${escapeXml(label)}</text>
  </g>`;
}

/* ===========================
   CARD 1 — HEADER (1280 x 440)
   =========================== */
function renderHeaderCard({ config, portrait, fontEngine, mode, palette, fontCss }) {
  const w = FULL_W;
  const h = 440;
  const { duration, offAt } = config.animation.header;
  const offEnd = getOffEndPct(duration, offAt);

  const nameLayout = fontEngine.textToGlyphPaths(config.fullName, {
    fontSize: 78,
    letterSpacing: 3.5,
    x: 454,
    y: 196
  });

  const nameTubes = renderTubeLetters({
    glyphs: nameLayout.glyphs,
    prefix: 'hdr_name',
    duration,
    offAt,
    startPct: 8,
    spreadPct: 38,
    strokeWidth: 2.2,
    coreWidth: 0.75,
    palette,
    mode,
    fillAfter: true
  });

  const cssParts = [nameTubes.css];
  const baseParts = [];
  const tubeParts = [nameTubes.tubes];
  const overlayParts = [nameTubes.fills];

  // Subtle architectural framing panel behind the portrait
  baseParts.push(
    `<rect x="24" y="20" width="400" height="400" rx="10" fill="${mode === 'dark' ? palette.secondaryBackground : palette.secondaryBackground}" opacity="${mode === 'dark' ? '0.28' : '0.45'}" stroke="${palette.cardEdge}" stroke-width="1"/>`
  );

  // Portrait traced paths drawn top-to-bottom over ~4s (55% of 7.2s loop)
  const drawSpanPct = Math.min(55, (config.portrait.drawDurationSec / duration) * 100);
  const pCount = Math.max(1, portrait.paths.length);
  portrait.paths.forEach((p, idx) => {
    const startPct = 2 + (idx / pCount) * (drawSpanPct * 0.78);
    const endPct = startPct + Math.max(8, drawSpanPct * 0.24);
    const kName = `hdr_p_${idx}`;
    const isOutline = p.layer === 'outline';
    const isLip = p.layer === 'lip';
    const strokeW = isOutline ? 1.8 : isLip ? 1.2 : 1.05;
    const strokeCol = isOutline ? palette.accent : isLip ? palette.accentSecondary : palette.text;
    const targetOp = isOutline ? 0.96 : isLip ? 0.85 : 0.78;
    cssParts.push(makeTubeKeyframes(kName, startPct, endPct, offAt, offEnd, targetOp));
    cssParts.push(`.${kName} { animation: ${kName} ${duration}s ease-out infinite; }`);
    tubeParts.push(
      `<path class="tube ${kName}" pathLength="1" d="${p.d}" transform="translate(24, 20)" stroke="${strokeCol}" stroke-width="${strokeW}"/>`
    );
  });

  // Underline tube below name
  cssParts.push(makeTubeKeyframes('hdr_rule', 36, 54, offAt, offEnd, 1));
  cssParts.push(`.hdr_rule { animation: hdr_rule ${duration}s ease-in-out infinite; }`);
  tubeParts.push(
    `<path class="tube hdr_rule" pathLength="1" d="M 454 220 H 1212" stroke="${palette.accent}" stroke-width="2.4"/>`
  );
  if (mode === 'dark') {
    tubeParts.push(
      `<path class="tube hdr_rule" pathLength="1" d="M 454 220 H 1212" stroke="${palette.neonCore}" stroke-width="0.7"/>`
    );
  }

  // Eyebrow label
  cssParts.push(makeFadeKeyframes('hdr_eyebrow', 2, 16, offAt, offEnd, 0.9));
  cssParts.push(`.hdr_eyebrow { animation: hdr_eyebrow ${duration}s ease-out infinite; }`);
  overlayParts.push(
    `<text class="static-reveal hdr_eyebrow" x="454" y="102" fill="${palette.accent}" font-size="12" letter-spacing="0.24em">ELECTRIC INTELLIGENCE × MIDNIGHT ARCHITECT</text>`
  );

  // Role typing reveal
  cssParts.push(makeFadeKeyframes('hdr_role', 42, 62, offAt, offEnd, 1));
  cssParts.push(`.hdr_role { animation: hdr_role ${duration}s ease-out infinite; }`);
  overlayParts.push(
    `<text class="static-reveal hdr_role" x="454" y="264" fill="${palette.text}" font-size="22" font-weight="500">${escapeXml(config.role)}</text>`
  );

  // Tagline
  cssParts.push(makeFadeKeyframes('hdr_tag', 50, 68, offAt, offEnd, 0.92));
  cssParts.push(`.hdr_tag { animation: hdr_tag ${duration}s ease-out infinite; }`);
  overlayParts.push(
    `<text class="static-reveal hdr_tag" x="454" y="302" fill="${palette.textSecondary}" font-size="14" letter-spacing="0.06em">${escapeXml(config.tagline)}</text>`
  );

  // Map pin tube + location & @username
  cssParts.push(makeTubeKeyframes('hdr_pin', 56, 70, offAt, offEnd, 1));
  cssParts.push(`.hdr_pin { animation: hdr_pin ${duration}s ease-in-out infinite; }`);
  tubeParts.push(
    `<g transform="translate(454, 336)">` +
    `<path class="tube hdr_pin" pathLength="1" d="M 10 21 C 10 21 3 13.8 3 8.8 A 7 7 0 1 1 17 8.8 C 17 13.8 10 21 10 21 Z" stroke="${palette.accent}" stroke-width="1.8"/>` +
    `<circle class="tube hdr_pin" pathLength="1" cx="10" cy="8.8" r="2.4" stroke="${palette.accentSecondary}" stroke-width="1.4"/>` +
    `</g>`
  );

  cssParts.push(makeFadeKeyframes('hdr_meta', 60, 74, offAt, offEnd, 1));
  cssParts.push(`.hdr_meta { animation: hdr_meta ${duration}s ease-out infinite; }`);
  overlayParts.push(
    `<text class="static-reveal hdr_meta" x="484" y="352" fill="${palette.text}" font-size="14">${escapeXml(config.location)}</text>` +
    `<text class="static-reveal hdr_meta" x="688" y="352" fill="${palette.accent}" font-size="14" font-weight="600">@${escapeXml(config.username)}</text>`
  );

  // Philosophy footer line on right
  cssParts.push(makeFadeKeyframes('hdr_phil', 64, 78, offAt, offEnd, 0.78));
  cssParts.push(`.hdr_phil { animation: hdr_phil ${duration}s ease-out infinite; }`);
  overlayParts.push(
    `<text class="static-reveal hdr_phil" x="454" y="392" fill="${palette.textSecondary}" font-size="12" letter-spacing="0.08em">${escapeXml(config.philosophy)}</text>`
  );

  return wrapSvg({
    width: w,
    height: h,
    title: `${config.fullName} — Identity Header`,
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    baseContent: baseParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

/* ===========================
   CARD 2 — ABOUT ME (1280 x 320)
   =========================== */
function renderAboutCard({ config, fontEngine, mode, palette, fontCss }) {
  const w = FULL_W;
  const timeline = Array.isArray(config.about.timeline) ? config.about.timeline : [];
  const h = Math.max(300, 210 + Math.max(1, timeline.length) * 52);
  const { duration, offAt } = config.animation.about;
  const offEnd = getOffEndPct(duration, offAt);

  const heading = fontEngine.textToGlyphPaths(config.about.heading, { fontSize: 34, letterSpacing: 2, x: 48, y: 66 });
  const headingTubes = renderTubeLetters({
    glyphs: heading.glyphs,
    prefix: 'abt_h',
    duration,
    offAt,
    startPct: 4,
    spreadPct: 26,
    strokeWidth: 1.8,
    coreWidth: 0.6,
    palette,
    mode
  });

  const cssParts = [headingTubes.css];
  const tubeParts = [headingTubes.tubes];
  const overlayParts = [];

  // Electric-lime underline
  cssParts.push(makeTubeKeyframes('abt_rule', 20, 38, offAt, offEnd, 1));
  cssParts.push(`.abt_rule { animation: abt_rule ${duration}s ease-in-out infinite; }`);
  tubeParts.push(
    `<path class="tube abt_rule" pathLength="1" d="M 48 80 H ${w - 48}" stroke="${palette.accent}" stroke-width="2"/>`
  );

  // Left vertical timeline tube
  const railX = 684;
  const railBottom = h - 38;
  cssParts.push(makeTubeKeyframes('abt_rail', 26, 56, offAt, offEnd, 1));
  cssParts.push(`.abt_rail { animation: abt_rail ${duration}s ease-in-out infinite; }`);
  tubeParts.push(
    `<path class="tube abt_rail" pathLength="1" d="M ${railX} 112 V ${railBottom}" stroke="${palette.accent}" stroke-width="2"/>`
  );

  // About paragraphs on left column
  config.about.paragraphs.forEach((para, idx) => {
    const fName = `abt_p_${idx}`;
    cssParts.push(makeFadeKeyframes(fName, 22 + idx * 10, 38 + idx * 10, offAt, offEnd, 0.94));
    cssParts.push(`.${fName} { animation: ${fName} ${duration}s ease-out infinite; }`);
    const lines = wrapText(para, 66);
    const yBase = 122 + idx * 54;
    lines.forEach((line, lIdx) => {
      overlayParts.push(
        `<text class="static-reveal ${fName}" x="48" y="${yBase + lIdx * 19}" fill="${palette.text}" font-size="13.5">${escapeXml(line)}</text>`
      );
    });
  });

  // Right column: Timeline entries (newest first) or honest empty state
  overlayParts.push(
    `<text x="${railX + 26}" y="114" fill="${palette.accent}" font-size="11" letter-spacing="0.16em">TIMELINE</text>`
  );

  if (timeline.length === 0) {
    cssParts.push(makeTubeKeyframes('abt_ring_empty', 34, 48, offAt, offEnd, 0.7));
    cssParts.push(`.abt_ring_empty { animation: abt_ring_empty ${duration}s ease-in-out infinite; }`);
    tubeParts.push(
      `<circle class="tube abt_ring_empty" pathLength="1" cx="${railX}" cy="146" r="7" stroke="${palette.accent}" stroke-width="2"/>`
    );
    cssParts.push(makeFadeKeyframes('abt_empty', 42, 58, offAt, offEnd, 0.85));
    cssParts.push(`.abt_empty { animation: abt_empty ${duration}s ease-out infinite; }`);
    overlayParts.push(
      `<text class="static-reveal abt_empty" x="${railX + 26}" y="150" fill="${palette.textSecondary}" font-size="13">No timeline entries added yet.</text>` +
      `<text class="static-reveal abt_empty" x="${railX + 26}" y="172" fill="${palette.textSecondary}" font-size="11.5" opacity="0.8">Add verified milestones in profile/config.json</text>`
    );
  } else {
    timeline.forEach((entry, idx) => {
      const cy = 148 + idx * 52;
      const start = 30 + idx * 10;
      const ringName = `abt_ring_${idx}`;
      const dateName = `abt_date_${idx}`;
      const descName = `abt_desc_${idx}`;
      cssParts.push(makeTubeKeyframes(ringName, start, start + 12, offAt, offEnd, 1));
      cssParts.push(makeFadeKeyframes(dateName, start + 6, start + 16, offAt, offEnd, 1));
      cssParts.push(makeFadeKeyframes(descName, start + 14, start + 26, offAt, offEnd, 0.95));
      cssParts.push(`.${ringName} { animation: ${ringName} ${duration}s ease-in-out infinite; }`);
      cssParts.push(`.${dateName} { animation: ${dateName} ${duration}s ease-out infinite; }`);
      cssParts.push(`.${descName} { animation: ${descName} ${duration}s ease-out infinite; }`);
      tubeParts.push(
        `<circle class="tube ${ringName}" pathLength="1" cx="${railX}" cy="${cy}" r="7" stroke="${palette.accent}" stroke-width="2"/>`
      );
      if (idx === 0) {
        overlayParts.push(
          `<circle class="static-reveal ${dateName}" cx="${railX}" cy="${cy}" r="3.8" fill="${palette.accent}"/>`
        );
      }
      overlayParts.push(
        `<text class="static-reveal ${dateName}" x="${railX + 26}" y="${cy - 4}" fill="${palette.accent}" font-size="12" font-weight="600">${escapeXml(entry.date || '')}</text>` +
        `<text class="static-reveal ${descName}" x="${railX + 26}" y="${cy + 14}" fill="${palette.text}" font-size="12.5">${escapeXml(entry.description || '')}</text>`
      );
    });
  }

  return wrapSvg({
    width: w,
    height: h,
    title: 'About Suvro Kayal',
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

/* ===========================
   CARD 3 — TECH STACK (1280 x 356)
   =========================== */
function renderStackCard({ config, fontEngine, mode, palette, fontCss }) {
  const w = FULL_W;
  const h = 356;
  const { duration, offAt } = config.animation.stack;
  const offEnd = getOffEndPct(duration, offAt);

  const heading = fontEngine.textToGlyphPaths(config.techStack.heading, { fontSize: 34, letterSpacing: 2, x: 48, y: 66 });
  const headingTubes = renderTubeLetters({
    glyphs: heading.glyphs,
    prefix: 'stk_h',
    duration,
    offAt,
    startPct: 2,
    spreadPct: 18,
    strokeWidth: 1.8,
    coreWidth: 0.6,
    palette,
    mode
  });

  const cssParts = [headingTubes.css];
  const baseParts = [];
  const tubeParts = [headingTubes.tubes];
  const overlayParts = [
    `<text x="${w - 48}" y="62" text-anchor="end" fill="${palette.textSecondary}" font-size="12" letter-spacing="0.06em">${escapeXml(config.techStack.subheading)}</text>`
  ];

  cssParts.push(makeTubeKeyframes('stk_rule', 10, 24, offAt, offEnd, 1));
  cssParts.push(`.stk_rule { animation: stk_rule ${duration}s ease-in-out infinite; }`);
  tubeParts.push(
    `<path class="tube stk_rule" pathLength="1" d="M 48 80 H ${w - 48}" stroke="${palette.accent}" stroke-width="2"/>`
  );

  // Flatten up to 16 technologies, 8 rounded tiles per row
  const flatItems = [];
  for (const group of config.techStack.groups) {
    for (const item of group.items) {
      if (flatItems.length < 16) {
        flatItems.push({ ...item, group: group.name });
      }
    }
  }

  const cols = 8;
  const tileW = 136;
  const tileH = 104;
  const gapX = 14;
  const gapY = 18;
  const startX = 48;
  const startY = 106;

  flatItems.forEach((item, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const x = startX + col * (tileW + gapX);
    const y = startY + row * (tileH + gapY);

    const tileStart = 8 + idx * 3.1;
    const tileDrawEnd = tileStart + 11;
    const iconStart = tileStart + 4;
    const iconEnd = iconStart + 14;
    const labelStart = tileStart + 9;
    const labelEnd = labelStart + 10;

    const kTile = `stk_t_${idx}`;
    const kIcon = `stk_i_${idx}`;
    const kLbl = `stk_l_${idx}`;

    cssParts.push(makeTubeKeyframes(kTile, tileStart, tileDrawEnd, offAt, offEnd, 0.92));
    cssParts.push(makeTubeKeyframes(kIcon, iconStart, iconEnd, offAt, offEnd, 1));
    cssParts.push(makeFadeKeyframes(kLbl, labelStart, labelEnd, offAt, offEnd, 1));
    cssParts.push(`.${kTile} { animation: ${kTile} ${duration}s ease-in-out infinite; }`);
    cssParts.push(`.${kIcon} { animation: ${kIcon} ${duration}s ease-in-out infinite; }`);
    cssParts.push(`.${kLbl} { animation: ${kLbl} ${duration}s ease-out infinite; }`);

    baseParts.push(
      `<rect x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="10" fill="${palette.secondaryBackground}" opacity="${mode === 'dark' ? '0.26' : '0.45'}"/>`
    );
    tubeParts.push(
      `<rect class="tube ${kTile}" pathLength="1" x="${x}" y="${y}" width="${tileW}" height="${tileH}" rx="10" stroke="${palette.accent}" stroke-width="1.35"/>`
    );

    const iconPath = getSimpleIconPath(item.slug);
    const iconScale = 1.48;
    const ix = x + (tileW - 24 * iconScale) / 2;
    const iy = y + 18;
    tubeParts.push(
      `<g transform="translate(${ix.toFixed(1)}, ${iy.toFixed(1)}) scale(${iconScale})">` +
      `<path class="tube ${kIcon}" pathLength="1" d="${iconPath}" stroke="${palette.text}" stroke-width="1.25"/>` +
      `</g>`
    );

    overlayParts.push(
      `<text class="static-reveal ${kLbl}" x="${x + tileW / 2}" y="${y + 78}" text-anchor="middle" fill="${palette.text}" font-size="12.5" font-weight="600">${escapeXml(item.name)}</text>` +
      `<text class="static-reveal ${kLbl}" x="${x + tileW / 2}" y="${y + 93}" text-anchor="middle" fill="${palette.textSecondary}" font-size="9" letter-spacing="0.06em">${escapeXml(shortGroupName(item.group))}</text>`
    );
  });

  return wrapSvg({
    width: w,
    height: h,
    title: 'Technology Stack',
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    baseContent: baseParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

function shortGroupName(group) {
  if (group === 'Web Development') return 'WEB';
  if (group === 'AI & Machine Learning') return 'AI / ML';
  if (group === 'Databases & Backend') return 'DATA / BE';
  if (group === 'Development Tools') return 'TOOLS';
  return 'LANG';
}

/* ===========================
   CARD 4 — GITHUB STATS (630 x 320)
   =========================== */
function renderStatsCard({ config, data, fontEngine, mode, palette, fontCss }) {
  const w = HALF_W;
  const h = 320;
  const { duration, offAt } = config.animation.stats;
  const offEnd = getOffEndPct(duration, offAt);

  const heading = fontEngine.textToGlyphPaths('GITHUB STATS', { fontSize: 28, letterSpacing: 1.8, x: 34, y: 54 });
  const headingTubes = renderTubeLetters({
    glyphs: heading.glyphs,
    prefix: 'sts_h',
    duration,
    offAt,
    startPct: 3,
    spreadPct: 22,
    strokeWidth: 1.7,
    coreWidth: 0.55,
    palette,
    mode
  });

  const cssParts = [headingTubes.css];
  const tubeParts = [headingTubes.tubes];
  const overlayParts = [];

  const isPending = !data;
  const isSample = Boolean(data?.isSample);
  if (isPending) {
    overlayParts.push(renderStatusBadge(w, 'AWAITING LIVE DATA', palette));
  } else if (isSample && config.display?.showSampleBadge) {
    overlayParts.push(renderStatusBadge(w, 'SAMPLE DATA', palette));
  }

  cssParts.push(makeTubeKeyframes('sts_rule', 16, 32, offAt, offEnd, 1));
  cssParts.push(`.sts_rule { animation: sts_rule ${duration}s ease-in-out infinite; }`);
  tubeParts.push(`<path class="tube sts_rule" pathLength="1" d="M 34 68 H ${w - 34}" stroke="${palette.accent}" stroke-width="1.8"/>`);

  const rows = [
    { label: 'COMMITS', value: isPending ? '—' : String(data.stats.commits) },
    { label: 'PULL REQUESTS', value: isPending ? '—' : String(data.stats.pullRequests) },
    { label: 'ISSUES', value: isPending ? '—' : String(data.stats.issues) },
    { label: 'STARS', value: isPending ? '—' : String(data.stats.stars) },
    { label: 'REPOSITORIES', value: isPending ? '—' : String(data.stats.repositories) }
  ];

  rows.forEach((row, idx) => {
    const y = 112 + idx * 42;
    const lblName = `sts_lbl_${idx}`;
    cssParts.push(makeFadeKeyframes(lblName, 18 + idx * 7, 30 + idx * 7, offAt, offEnd, 0.95));
    cssParts.push(`.${lblName} { animation: ${lblName} ${duration}s ease-out infinite; }`);
    overlayParts.push(
      `<text class="static-reveal ${lblName}" x="38" y="${y}" fill="${palette.textSecondary}" font-size="13" letter-spacing="0.1em">${row.label}</text>`
    );

    const digitLayout = fontEngine.textToGlyphPaths(row.value, {
      fontSize: 28,
      letterSpacing: 1.5,
      x: w - 38,
      y: y + 4,
      align: 'right'
    });
    const digitTubes = renderTubeLetters({
      glyphs: digitLayout.glyphs,
      prefix: `sts_d_${idx}`,
      duration,
      offAt,
      startPct: 22 + idx * 7,
      spreadPct: 16,
      strokeWidth: 1.6,
      coreWidth: 0.55,
      palette,
      mode,
      fillAfter: true
    });
    cssParts.push(digitTubes.css);
    tubeParts.push(digitTubes.tubes);
    overlayParts.push(digitTubes.fills);

    if (idx < rows.length - 1) {
      overlayParts.push(
        `<line x1="34" y1="${y + 16}" x2="${w - 34}" y2="${y + 16}" stroke="${palette.faint}" stroke-width="1"/>`
      );
    }
  });

  return wrapSvg({
    width: w,
    height: h,
    title: isPending ? 'GitHub Stats (Awaiting Live Data)' : isSample ? 'GitHub Stats (Sample Data)' : 'GitHub Stats',
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

/* ===========================
   CARD 5 — LANGUAGES (630 x 320)
   =========================== */
function renderLanguagesCard({ config, data, fontEngine, mode, palette, fontCss }) {
  const w = HALF_W;
  const h = 320;
  const { duration, offAt } = config.animation.languages;
  const offEnd = getOffEndPct(duration, offAt);

  const heading = fontEngine.textToGlyphPaths('LANGUAGES', { fontSize: 28, letterSpacing: 1.8, x: 34, y: 54 });
  const headingTubes = renderTubeLetters({
    glyphs: heading.glyphs,
    prefix: 'lng_h',
    duration,
    offAt,
    startPct: 3,
    spreadPct: 22,
    strokeWidth: 1.7,
    coreWidth: 0.55,
    palette,
    mode
  });

  const cssParts = [headingTubes.css];
  const baseParts = [];
  const tubeParts = [headingTubes.tubes];
  const overlayParts = [];

  const isPending = !data;
  const isSample = Boolean(data?.isSample);
  if (isPending) {
    overlayParts.push(renderStatusBadge(w, 'AWAITING LIVE DATA', palette));
  } else if (isSample && config.display?.showSampleBadge) {
    overlayParts.push(renderStatusBadge(w, 'SAMPLE DATA', palette));
  }

  cssParts.push(makeTubeKeyframes('lng_rule', 16, 32, offAt, offEnd, 1));
  cssParts.push(`.lng_rule { animation: lng_rule ${duration}s ease-in-out infinite; }`);
  tubeParts.push(`<path class="tube lng_rule" pathLength="1" d="M 34 68 H ${w - 34}" stroke="${palette.accent}" stroke-width="1.8"/>`);

  const langs = isPending ? [] : data.languages.slice(0, 5);
  const trackX = 34;
  const trackW = w - 68;

  if (langs.length === 0) {
    overlayParts.push(
      `<text x="${w / 2}" y="172" text-anchor="middle" fill="${palette.text}" font-size="13.5" font-weight="600">${isPending ? 'Awaiting live GitHub language data.' : 'No language statistics fetched yet.'}</text>` +
      `<text x="${w / 2}" y="198" text-anchor="middle" fill="${palette.textSecondary}" font-size="11.5">Populated automatically via GitHub Actions.</text>`
    );
  } else {
    langs.forEach((lang, idx) => {
      const y = 104 + idx * 42;
      const barY = y + 12;
      const pct = Math.max(0, Math.min(100, Number(lang.percent) || 0));
      const fillW = Math.max(6, (pct / 100) * trackW);

      const kBar = `lng_b_${idx}`;
      const kLbl = `lng_l_${idx}`;
      cssParts.push(makeTubeKeyframes(kBar, 22 + idx * 8, 42 + idx * 8, offAt, offEnd, 1));
      cssParts.push(makeFadeKeyframes(kLbl, 18 + idx * 8, 32 + idx * 8, offAt, offEnd, 1));
      cssParts.push(`.${kBar} { animation: ${kBar} ${duration}s ease-in-out infinite; }`);
      cssParts.push(`.${kLbl} { animation: ${kLbl} ${duration}s ease-out infinite; }`);

      overlayParts.push(
        `<text class="static-reveal ${kLbl}" x="${trackX}" y="${y}" fill="${palette.text}" font-size="13" font-weight="600">${escapeXml(lang.name)}</text>` +
        `<text class="static-reveal ${kLbl}" x="${trackX + trackW}" y="${y}" text-anchor="end" fill="${palette.accent}" font-size="12.5">${pct.toFixed(1)}%</text>`
      );

      baseParts.push(
        `<line x1="${trackX}" y1="${barY}" x2="${trackX + trackW}" y2="${barY}" stroke="${palette.faint}" stroke-width="8" stroke-linecap="round"/>`
      );
      tubeParts.push(
        `<path class="tube ${kBar}" pathLength="1" d="M ${trackX} ${barY} H ${(trackX + fillW).toFixed(1)}" stroke="${palette.accent}" stroke-width="7.5"/>`
      );
      if (mode === 'dark') {
        tubeParts.push(
          `<path class="tube ${kBar}" pathLength="1" d="M ${trackX} ${barY} H ${(trackX + fillW).toFixed(1)}" stroke="${palette.neonCore}" stroke-width="1.4"/>`
        );
      }
    });
  }

  return wrapSvg({
    width: w,
    height: h,
    title: isPending ? 'Languages Distribution (Awaiting Live Data)' : isSample ? 'Languages Distribution (Sample Data)' : 'Languages Distribution',
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    baseContent: baseParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

/* ===========================
   CARD 6 — CONTRIBUTIONS (1280 x 300)
   =========================== */
function renderContributionsCard({ config, data, fontEngine, mode, palette, fontCss }) {
  const w = FULL_W;
  const h = 300;
  const { duration, offAt } = config.animation.contributions;
  const offEnd = getOffEndPct(duration, offAt);

  const heading = fontEngine.textToGlyphPaths('CONTRIBUTIONS', { fontSize: 32, letterSpacing: 2, x: 48, y: 60 });
  const headingTubes = renderTubeLetters({
    glyphs: heading.glyphs,
    prefix: 'cnt_h',
    duration,
    offAt,
    startPct: 2,
    spreadPct: 20,
    strokeWidth: 1.75,
    coreWidth: 0.55,
    palette,
    mode
  });

  const cssParts = [headingTubes.css];
  const baseParts = [];
  const tubeParts = [headingTubes.tubes];
  const overlayParts = [];

  const isPending = !data;
  const isSample = Boolean(data?.isSample);
  if (isPending) {
    overlayParts.push(renderStatusBadge(w, 'AWAITING LIVE DATA', palette));
  } else if (isSample && config.display?.showSampleBadge) {
    overlayParts.push(renderStatusBadge(w, 'SAMPLE DATA', palette));
  }

  cssParts.push(makeTubeKeyframes('cnt_rule', 10, 26, offAt, offEnd, 1));
  cssParts.push(`.cnt_rule { animation: cnt_rule ${duration}s ease-in-out infinite; }`);
  tubeParts.push(`<path class="tube cnt_rule" pathLength="1" d="M 48 74 H ${w - 48}" stroke="${palette.accent}" stroke-width="1.8"/>`);

  const weeks = isPending ? Array.from({ length: 52 }, () => ({ contributionDays: [] })) : (data.calendar?.weeks || []).slice(-52);
  const cellSize = 13.5;
  const cellGap = 3.5;
  const gridX = 48;
  const gridY = 104;
  const step = cellSize + cellGap;

  // Map longest streak dates
  const streakStart = isPending ? null : data.streaks?.longest?.start;
  const streakEnd = isPending ? null : data.streaks?.longest?.end;
  let longestStartCol = -1;
  let longestEndCol = -1;

  weeks.forEach((week, wIdx) => {
    const kWeek = `cnt_w_${wIdx}`;
    const startPct = 10 + (wIdx / Math.max(1, weeks.length)) * 46;
    cssParts.push(makeFadeKeyframes(kWeek, startPct, startPct + 10, offAt, offEnd, 1));
    cssParts.push(`.${kWeek} { animation: ${kWeek} ${duration}s ease-out infinite; }`);

    const weekCells = [];
    if (isPending) {
      for (let dIdx = 0; dIdx < 7; dIdx++) {
        const x = gridX + wIdx * step;
        const y = gridY + dIdx * step;
        weekCells.push(
          `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cellSize}" height="${cellSize}" rx="2.5" fill="none" stroke="${palette.faint}" stroke-width="0.8"/>`
        );
      }
    } else {
      (week.contributionDays || []).forEach((day, dIdx) => {
        if (streakStart && streakEnd && day.date >= streakStart && day.date <= streakEnd) {
          if (longestStartCol === -1) longestStartCol = wIdx;
          longestEndCol = wIdx;
        }
        const x = gridX + wIdx * step;
        const y = gridY + dIdx * step;
        const c = Number(day.contributionCount) || 0;
        const level = c === 0 ? 0 : c === 1 ? 1 : c <= 3 ? 2 : 3;
        const fillOpacity = level === 0 ? 0.08 : level === 1 ? 0.35 : level === 2 ? 0.65 : 0.96;
        const fillColor = level === 0 ? palette.textSecondary : palette.accent;
        const strokeCol = level === 0 ? palette.faint : palette.accent;
        weekCells.push(
          `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${cellSize}" height="${cellSize}" rx="2.5" fill="${fillColor}" fill-opacity="${fillOpacity}" stroke="${strokeCol}" stroke-width="0.7"/>`
        );
      });
    }
    baseParts.push(`<g class="static-reveal ${kWeek}">${weekCells.join('')}</g>`);
  });

  // Pale-light sweep pulse across the calendar
  const gridWidth = weeks.length * step;
  cssParts.push(`
@keyframes cnt_sweep {
  0%, 48% { transform: translateX(0px); opacity: 0; }
  52% { opacity: 0.28; }
  72% { transform: translateX(${gridWidth.toFixed(0)}px); opacity: 0.28; }
  76%, 100% { transform: translateX(${gridWidth.toFixed(0)}px); opacity: 0; }
}
.cnt_sweep { animation: cnt_sweep ${duration}s ease-in-out infinite; }`);
  overlayParts.push(
    `<rect class="pulse-beam cnt_sweep" x="${gridX}" y="${gridY - 2}" width="18" height="${(7 * step + 2).toFixed(1)}" rx="3" fill="${palette.neonCore}" opacity="0"/>`
  );

  // Underline tube beneath the longest streak
  if (!isPending && longestStartCol >= 0 && longestEndCol >= longestStartCol) {
    const sx = gridX + longestStartCol * step;
    const ex = gridX + (longestEndCol + 1) * step - cellGap;
    const sy = gridY + 7 * step + 10;
    cssParts.push(makeTubeKeyframes('cnt_streak_bar', 54, 66, offAt, offEnd, 1));
    cssParts.push(`.cnt_streak_bar { animation: cnt_streak_bar ${duration}s ease-in-out infinite; }`);
    tubeParts.push(
      `<path class="tube cnt_streak_bar" pathLength="1" d="M ${sx.toFixed(1)} ${sy.toFixed(1)} H ${ex.toFixed(1)}" stroke="${palette.accentSecondary}" stroke-width="2.6"/>`
    );
    overlayParts.push(
      `<text x="${((sx + ex) / 2).toFixed(1)}" y="${(sy + 17).toFixed(1)}" text-anchor="middle" fill="${palette.accent}" font-size="10.5" letter-spacing="0.08em">LONGEST STREAK</text>`
    );
  }

  // Range caption under grid
  overlayParts.push(
    `<text x="${gridX}" y="${h - 24}" fill="${palette.textSecondary}" font-size="11">${
      isPending
        ? 'Awaiting live GitHub contribution data — refreshes daily via GitHub Actions.'
        : `${escapeXml(data.calendar?.rangeStart || '')} → ${escapeXml(data.calendar?.rangeEnd || '')}`
    }</text>`
  );

  // Right-side summary metrics
  const mx = 968;
  const metrics = isPending
    ? [
        { label: 'TOTAL CONTRIBUTIONS', value: '—', sub: 'Awaiting live data' },
        { label: 'CURRENT STREAK', value: '—', sub: 'Awaiting live data' },
        { label: 'LONGEST STREAK', value: '—', sub: 'Awaiting live data' }
      ]
    : [
        {
          label: 'TOTAL CONTRIBUTIONS',
          value: String(data.stats.totalContributions),
          sub: 'Last 12 months'
        },
        {
          label: 'CURRENT STREAK',
          value: `${data.streaks.current.count} days`,
          sub: data.streaks.current.start ? `${data.streaks.current.start} – ${data.streaks.current.end}` : 'No active streak'
        },
        {
          label: 'LONGEST STREAK',
          value: `${data.streaks.longest.count} days`,
          sub: data.streaks.longest.start ? `${data.streaks.longest.start} – ${data.streaks.longest.end}` : '—'
        }
      ];

  metrics.forEach((m, idx) => {
    const my = 112 + idx * 60;
    const kM = `cnt_m_${idx}`;
    cssParts.push(makeFadeKeyframes(kM, 20 + idx * 10, 34 + idx * 10, offAt, offEnd, 1));
    cssParts.push(`.${kM} { animation: ${kM} ${duration}s ease-out infinite; }`);
    overlayParts.push(
      `<g class="static-reveal ${kM}">` +
      `<text x="${mx}" y="${my}" fill="${palette.textSecondary}" font-size="10.5" letter-spacing="0.12em">${m.label}</text>` +
      `<text x="${mx}" y="${my + 24}" fill="${palette.accent}" font-size="22" font-weight="700">${escapeXml(m.value)}</text>` +
      `<text x="${mx}" y="${my + 40}" fill="${palette.textSecondary}" font-size="10.5">${escapeXml(m.sub)}</text>` +
      `</g>`
    );
  });

  return wrapSvg({
    width: w,
    height: h,
    title: isPending ? 'Contribution Graph (Awaiting Live Data)' : isSample ? 'Contribution Graph (Sample Data)' : 'Contribution Graph',
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    baseContent: baseParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

/* ===========================
   EXTRA SECTION CARDS — CURRENTLY EXPLORING & BEYOND CODE
   =========================== */
function renderThreeColumnCard({ title, heading, items, duration, offAt, prefix, mode, palette, fontEngine, fontCss, modeLabel = 'title' }) {
  const w = FULL_W;
  const h = 236;
  const offEnd = getOffEndPct(duration, offAt);

  const headLayout = fontEngine.textToGlyphPaths(heading, { fontSize: 30, letterSpacing: 1.8, x: 48, y: 58 });
  const headTubes = renderTubeLetters({
    glyphs: headLayout.glyphs,
    prefix: `${prefix}_h`,
    duration,
    offAt,
    startPct: 3,
    spreadPct: 24,
    strokeWidth: 1.7,
    coreWidth: 0.55,
    palette,
    mode
  });

  const cssParts = [headTubes.css];
  const baseParts = [];
  const tubeParts = [headTubes.tubes];
  const overlayParts = [];

  cssParts.push(makeTubeKeyframes(`${prefix}_rule`, 16, 32, offAt, offEnd, 1));
  cssParts.push(`.${prefix}_rule { animation: ${prefix}_rule ${duration}s ease-in-out infinite; }`);
  tubeParts.push(`<path class="tube ${prefix}_rule" pathLength="1" d="M 48 72 H ${w - 48}" stroke="${palette.accent}" stroke-width="1.8"/>`);

  const colW = 376;
  const gap = 28;
  items.slice(0, 3).forEach((item, idx) => {
    const x = 48 + idx * (colW + gap);
    const y = 94;
    const bh = 112;
    const kBox = `${prefix}_b_${idx}`;
    const kTxt = `${prefix}_t_${idx}`;
    cssParts.push(makeTubeKeyframes(kBox, 20 + idx * 10, 38 + idx * 10, offAt, offEnd, 0.92));
    cssParts.push(makeFadeKeyframes(kTxt, 26 + idx * 10, 42 + idx * 10, offAt, offEnd, 1));
    cssParts.push(`.${kBox} { animation: ${kBox} ${duration}s ease-in-out infinite; }`);
    cssParts.push(`.${kTxt} { animation: ${kTxt} ${duration}s ease-out infinite; }`);

    baseParts.push(`<rect x="${x}" y="${y}" width="${colW}" height="${bh}" rx="10" fill="${palette.secondaryBackground}" opacity="${mode === 'dark' ? '0.26' : '0.45'}"/>`);
    tubeParts.push(`<rect class="tube ${kBox}" pathLength="1" x="${x}" y="${y}" width="${colW}" height="${bh}" rx="10" stroke="${palette.accent}" stroke-width="1.35"/>`);

    const labelText = modeLabel === 'title' ? item.title : item.label;
    const bodyText = modeLabel === 'title' ? item.detail : item.text;
    const bodyLines = wrapText(bodyText, 44);
    overlayParts.push(
      `<g class="static-reveal ${kTxt}">` +
      `<text x="${x + 20}" y="${y + 32}" fill="${palette.accent}" font-size="13.5" font-weight="600">${escapeXml(labelText)}</text>` +
      bodyLines.slice(0, 3).map((line, lIdx) =>
        `<text x="${x + 20}" y="${y + 58 + lIdx * 19}" fill="${palette.text}" font-size="12.5">${escapeXml(line)}</text>`
      ).join('') +
      `</g>`
    );
  });

  return wrapSvg({
    width: w,
    height: h,
    title,
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    baseContent: baseParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

/* ===========================
   CARD 7 — PROJECTS (1280 x 180)
   =========================== */
function renderProjectsCard({ config, fontEngine, mode, palette, fontCss }) {
  const verified = (config.projects || []).filter((p) => p.verified && p.url && p.description);
  const w = FULL_W;
  const h = verified.length > 0 ? 210 : 148;
  const { duration, offAt } = config.animation.projects;
  const offEnd = getOffEndPct(duration, offAt);

  const headLayout = fontEngine.textToGlyphPaths('PROJECTS', { fontSize: 30, letterSpacing: 1.8, x: 48, y: 58 });
  const headTubes = renderTubeLetters({
    glyphs: headLayout.glyphs,
    prefix: 'prj_h',
    duration,
    offAt,
    startPct: 4,
    spreadPct: 24,
    strokeWidth: 1.7,
    coreWidth: 0.55,
    palette,
    mode
  });

  const cssParts = [headTubes.css];
  const tubeParts = [headTubes.tubes];
  const overlayParts = [];

  cssParts.push(makeTubeKeyframes('prj_rule', 20, 36, offAt, offEnd, 1));
  cssParts.push(`.prj_rule { animation: prj_rule ${duration}s ease-in-out infinite; }`);
  tubeParts.push(`<path class="tube prj_rule" pathLength="1" d="M 48 72 H ${w - 48}" stroke="${palette.accent}" stroke-width="1.8"/>`);

  if (verified.length === 0) {
    cssParts.push(makeFadeKeyframes('prj_note', 30, 48, offAt, offEnd, 0.9));
    cssParts.push(`.prj_note { animation: prj_note ${duration}s ease-out infinite; }`);
    overlayParts.push(
      `<text class="static-reveal prj_note" x="48" y="112" fill="${palette.textSecondary}" font-size="13">Project cards will render here once verified repository URLs and descriptions are configured in profile/config.json.</text>`
    );
  } else {
    verified.slice(0, 4).forEach((p, idx) => {
      const colW = 280;
      const x = 48 + idx * (colW + 20);
      const y = 92;
      const kB = `prj_b_${idx}`;
      cssParts.push(makeTubeKeyframes(kB, 28 + idx * 8, 46 + idx * 8, offAt, offEnd, 1));
      cssParts.push(`.${kB} { animation: ${kB} ${duration}s ease-in-out infinite; }`);
      tubeParts.push(`<rect class="tube ${kB}" pathLength="1" x="${x}" y="${y}" width="${colW}" height="92" rx="10" stroke="${palette.accent}" stroke-width="1.35"/>`);
      overlayParts.push(
        `<text x="${x + 18}" y="${y + 28}" fill="${palette.accent}" font-size="14" font-weight="600">${escapeXml(p.name)}</text>` +
        `<text x="${x + 18}" y="${y + 50}" fill="${palette.text}" font-size="11.5">${escapeXml(p.description.slice(0, 42))}</text>` +
        `<text x="${x + 18}" y="${y + 74}" fill="${palette.textSecondary}" font-size="11">${escapeXml(p.language || '')}</text>`
      );
    });
  }

  return wrapSvg({
    width: w,
    height: h,
    title: 'Projects',
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

/* ===========================
   CARD 8 — LINKS BUTTON (300 x 86)
   =========================== */
function renderLinksCard({ config, mode, palette, fontCss }) {
  const link = (config.links || []).find((l) => l.enabled && l.url) || config.links[0];
  const w = 300;
  const h = 86;
  const { duration, offAt } = config.animation.links;
  const offEnd = getOffEndPct(duration, offAt);

  const cssParts = [
    makeTubeKeyframes('lnk_box', 6, 36, offAt, offEnd, 1),
    makeTubeKeyframes('lnk_ico', 18, 52, offAt, offEnd, 1),
    makeFadeKeyframes('lnk_txt', 28, 48, offAt, offEnd, 1),
    `.lnk_box { animation: lnk_box ${duration}s ease-in-out infinite; }`,
    `.lnk_ico { animation: lnk_ico ${duration}s ease-in-out infinite; }`,
    `.lnk_txt { animation: lnk_txt ${duration}s ease-out infinite; }`
  ];

  const iconPath = getSimpleIconPath(link.slug || 'github');
  const tubeParts = [
    `<rect class="tube lnk_box" pathLength="1" x="6" y="6" width="${w - 12}" height="${h - 12}" rx="12" stroke="${palette.accent}" stroke-width="2"/>`,
    `<g transform="translate(26, 25) scale(1.5)">` +
    `<path class="tube lnk_ico" pathLength="1" d="${iconPath}" stroke="${palette.text}" stroke-width="1.35"/>` +
    `</g>`
  ];

  const overlayParts = [
    `<g class="static-reveal lnk_txt">` +
    `<text x="78" y="39" fill="${palette.accent}" font-size="14" font-weight="700" letter-spacing="0.06em">${escapeXml(link.label.toUpperCase())}</text>` +
    `<text x="78" y="59" fill="${palette.text}" font-size="12">${escapeXml(link.handle || link.url.replace(/^https?:\/\//, ''))}</text>` +
    `</g>`
  ];

  return wrapSvg({
    width: w,
    height: h,
    title: `${link.label} — ${link.handle || link.url}`,
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    tubeContent: tubeParts.join('\n'),
    overlayContent: overlayParts.join('\n')
  });
}

/* ===========================
   CARD 9 — FOOTER (1280 x 148)
   =========================== */
function renderFooterCard({ config, fontEngine, mode, palette, fontCss, buildDate }) {
  const w = FULL_W;
  const h = 148;
  const { duration, offAt } = config.animation.footer;
  const offEnd = getOffEndPct(duration, offAt);

  const lineLayout = fontEngine.textToGlyphPaths(config.footer.line, {
    fontSize: 40,
    letterSpacing: 1.8,
    x: w / 2,
    y: 78,
    align: 'center'
  });

  const lineTubes = renderTubeLetters({
    glyphs: lineLayout.glyphs,
    prefix: 'ftr_l',
    duration,
    offAt,
    startPct: 6,
    spreadPct: 40,
    strokeWidth: 1.9,
    coreWidth: 0.65,
    palette,
    mode,
    fillAfter: true
  });

  const cssParts = [
    lineTubes.css,
    makeFadeKeyframes('ftr_sub', 42, 60, offAt, offEnd, 0.9),
    `.ftr_sub { animation: ftr_sub ${duration}s ease-out infinite; }`
  ];

  const overlayParts = [
    lineTubes.fills,
    `<text class="static-reveal ftr_sub" x="${w / 2}" y="114" text-anchor="middle" fill="${palette.textSecondary}" font-size="13" letter-spacing="0.06em">Lit up ${escapeXml(buildDate)}. ${escapeXml(config.footer.refreshNote)}</text>`
  ];

  return wrapSvg({
    width: w,
    height: h,
    title: `${config.footer.line} — Footer`,
    mode,
    palette,
    fontCss,
    css: cssParts.join('\n'),
    tubeContent: lineTubes.tubes,
    overlayContent: overlayParts.join('\n')
  });
}

function wrapText(text, maxChars) {
  const words = String(text).split(/\s+/);
  const lines = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if ((current + ' ' + word).length <= maxChars) {
      current += ' ' + word;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines;
}

function buildReadme(config) {
  const enabledLinks = (config.links || []).filter((l) => l.enabled && l.url);
  const linkHtml = enabledLinks
    .map(
      (l) =>
        `  <a href="${l.url}">\n` +
        `    <picture>\n` +
        `      <source media="(prefers-color-scheme: dark)" srcset="profile/cards/links-dark.svg" />\n` +
        `      <source media="(prefers-color-scheme: light)" srcset="profile/cards/links-light.svg" />\n` +
        `      <img alt="${l.label} profile for ${config.fullName}" src="profile/cards/links-dark.svg" width="23%" />\n` +
        `    </picture>\n` +
        `  </a>`
    )
    .join('\n');

  return `<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/header-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/header-light.svg" />
    <img alt="${config.fullName} — ${config.role}" src="profile/cards/header-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/about-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/about-light.svg" />
    <img alt="About ${config.fullName}" src="profile/cards/about-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/stack-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/stack-light.svg" />
    <img alt="Technology stack explored and used by ${config.fullName}" src="profile/cards/stack-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/stats-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/stats-light.svg" />
    <img alt="GitHub statistics for ${config.username}" src="profile/cards/stats-dark.svg" width="49%" />
  </picture>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/languages-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/languages-light.svg" />
    <img alt="Programming language distribution for ${config.username}" src="profile/cards/languages-dark.svg" width="49%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/contributions-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/contributions-light.svg" />
    <img alt="Contribution graph for ${config.username}" src="profile/cards/contributions-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/exploring-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/exploring-light.svg" />
    <img alt="Currently exploring — AI, ML, and intelligent systems" src="profile/cards/exploring-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/beyond-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/beyond-light.svg" />
    <img alt="Beyond code — mindset, philosophy, and craft" src="profile/cards/beyond-dark.svg" width="100%" />
  </picture>
</p>

<p align="center">
${linkHtml}
</p>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="profile/cards/footer-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="profile/cards/footer-light.svg" />
    <img alt="${config.footer.line}" src="profile/cards/footer-dark.svg" width="100%" />
  </picture>
</p>
`;
}

async function resolvePortraitPath(config) {
  const candidates = [
    path.join(ROOT_DIR, config.portrait.path),
    config.portrait.fallbackPath ? path.join(ROOT_DIR, config.portrait.fallbackPath) : null
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      await fs.access(candidate);
      return candidate;
    } catch {
      // try next
    }
  }
  return candidates[0];
}

async function main() {
  const config = JSON.parse(await fs.readFile(CONFIG_PATH, 'utf8'));
  const data = await loadGitHubData(config);
  const portraitPath = await resolvePortraitPath(config);
  const portrait = await tracePortrait({
    imagePath: portraitPath,
    traceWidth: config.portrait.traceWidth,
    featureThreshold: config.portrait.featureThreshold,
    lipDeltaThreshold: config.portrait.lipDeltaThreshold,
    targetHeight: 400
  });

  console.log(
    `[render] Traced ${portrait.paths.length} SVG paths from ${portrait.sourcePath}` +
    `${portrait.isMonochrome ? ' (monochrome mode)' : ''}${portrait.hasTransparency ? ' (alpha)' : ''}.`
  );

  if (!data) {
    console.warn('[render] No live profile/data/github.json found. Rendering honest awaiting-live-data states (no fabricated stats).');
  } else if (data.isSample) {
    console.warn('[render] No live profile/data/github.json found. Rendering stats/languages/contributions with visible SAMPLE DATA badge.');
  }

  const fontEngine = await loadFontEngine();
  const buildDate = formatDateReadable(new Date());

  // Build one shared compact base64 font subset covering all rendered text.
  const allText = [
    config.fullName,
    config.role,
    config.location,
    config.username,
    config.tagline,
    config.philosophy,
    config.about.heading,
    ...config.about.paragraphs,
    config.techStack.heading,
    config.techStack.subheading,
    ...config.techStack.groups.flatMap((g) => [g.name, ...g.items.map((i) => i.name)]),
    config.currentlyExploring.heading,
    ...config.currentlyExploring.items.flatMap((i) => [i.title, i.detail]),
    config.beyondCode.heading,
    ...config.beyondCode.items.flatMap((i) => [i.label, i.text]),
    config.footer.line,
    config.footer.refreshNote,
    buildDate,
    'GITHUB STATS LANGUAGES CONTRIBUTIONS PROJECTS SAMPLE DATA AWAITING LIVE DATA LONGEST STREAK CURRENT STREAK TOTAL CONTRIBUTIONS — –'
  ].join(' ');
  const fontCss = await fontEngine.getEmbeddedFontCss(allText);

  await fs.mkdir(CARDS_DIR, { recursive: true });

  const outputs = [];
  for (const mode of ['dark', 'light']) {
    const palette = config.theme[mode];
    outputs.push([`header-${mode}.svg`, renderHeaderCard({ config, portrait, fontEngine, mode, palette, fontCss })]);
    outputs.push([`about-${mode}.svg`, renderAboutCard({ config, fontEngine, mode, palette, fontCss })]);
    outputs.push([`stack-${mode}.svg`, renderStackCard({ config, fontEngine, mode, palette, fontCss })]);
    outputs.push([`stats-${mode}.svg`, renderStatsCard({ config, data, fontEngine, mode, palette, fontCss })]);
    outputs.push([`languages-${mode}.svg`, renderLanguagesCard({ config, data, fontEngine, mode, palette, fontCss })]);
    outputs.push([`contributions-${mode}.svg`, renderContributionsCard({ config, data, fontEngine, mode, palette, fontCss })]);
    outputs.push([
      `exploring-${mode}.svg`,
      renderThreeColumnCard({
        title: 'Currently Exploring',
        heading: config.currentlyExploring.heading,
        items: config.currentlyExploring.items,
        duration: 10.0,
        offAt: 89.0,
        prefix: 'exp',
        mode,
        palette,
        fontEngine,
        fontCss,
        modeLabel: 'title'
      })
    ]);
    outputs.push([
      `beyond-${mode}.svg`,
      renderThreeColumnCard({
        title: 'Beyond Code',
        heading: config.beyondCode.heading,
        items: config.beyondCode.items,
        duration: 10.0,
        offAt: 89.0,
        prefix: 'byd',
        mode,
        palette,
        fontEngine,
        fontCss,
        modeLabel: 'label'
      })
    ]);
    outputs.push([`projects-${mode}.svg`, renderProjectsCard({ config, fontEngine, mode, palette, fontCss })]);
    outputs.push([`links-${mode}.svg`, renderLinksCard({ config, mode, palette, fontCss })]);
    outputs.push([`footer-${mode}.svg`, renderFooterCard({ config, fontEngine, mode, palette, fontCss, buildDate })]);
  }

  for (const [filename, content] of outputs) {
    await fs.writeFile(path.join(CARDS_DIR, filename), content, 'utf8');
  }

  await fs.writeFile(README_PATH, buildReadme(config), 'utf8');
  console.log(`[render] Generated ${outputs.length} SVG cards in profile/cards/ and updated README.md.`);
}

main().catch((err) => {
  console.error('[render] Fatal error:', err);
  process.exit(1);
});
