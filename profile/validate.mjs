import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const CARDS_DIR = path.join(__dirname, 'cards');
const README_PATH = path.join(ROOT_DIR, 'README.md');

const EXPECTED_DIMENSIONS = {
  header: { w: 1280, h: 420 },
  about: { w: 1280 },
  stack: { w: 1280, h: 396 },
  stats: { w: 630, h: 356 },
  languages: { w: 630, h: 356 },
  contributions: { w: 1280, h: 336 },
  exploring: { w: 1280, h: 324 },
  beyond: { w: 1280, h: 324 },
  projects: { w: 1280 },
  links: { w: 320, h: 96 },
  footer: { w: 1280, h: 172 }
};

async function main() {
  const errors = [];
  const warnings = [];
  const files = await fs.readdir(CARDS_DIR);
  const svgFiles = files.filter((f) => f.endsWith('.svg')).sort();

  for (const base of Object.keys(EXPECTED_DIMENSIONS)) {
    for (const mode of ['dark', 'light']) {
      const name = `${base}-${mode}.svg`;
      if (!svgFiles.includes(name)) {
        errors.push(`Missing card file: ${name}`);
      }
    }
  }

  for (const file of svgFiles) {
    const content = await fs.readFile(path.join(CARDS_DIR, file), 'utf8');
    const isDark = file.endsWith('-dark.svg');
    const isLight = file.endsWith('-light.svg');
    const base = file.replace(/-(dark|light)\.svg$/, '');
    const exp = EXPECTED_DIMENSIONS[base];

    // Basic well-formed XML checks
    if (!content.startsWith('<svg ') || !content.trim().endsWith('</svg>')) {
      errors.push(`${file}: invalid root <svg> wrapper.`);
    }
    if (content.includes('<script')) {
      errors.push(`${file}: contains forbidden <script> tag.`);
    }
    if (!content.includes('prefers-reduced-motion: reduce')) {
      errors.push(`${file}: missing prefers-reduced-motion rule.`);
    }
    if (!content.includes('data:font/woff2;base64,')) {
      errors.push(`${file}: missing embedded base64 WOFF2 font subset.`);
    }
    if (/portrait\.(png|jpg|jpeg)/i.test(content)) {
      errors.push(`${file}: contains forbidden portrait reference.`);
    }
    if (content.includes('SAMPLE DATA')) {
      errors.push(`${file}: contains forbidden SAMPLE DATA badge.`);
    }
    if (!content.includes('@keyframes')) {
      errors.push(`${file}: missing CSS @keyframes animation.`);
    }

    // ViewBox and dimensions
    const vbMatch = content.match(/viewBox="0 0 (\d+) (\d+)"/);
    if (!vbMatch) {
      errors.push(`${file}: missing viewBox.`);
    } else if (exp) {
      const vw = Number(vbMatch[1]);
      const vh = Number(vbMatch[2]);
      if (vw !== exp.w) errors.push(`${file}: expected width ${exp.w}, got ${vw}.`);
      if (exp.h && vh !== exp.h) errors.push(`${file}: expected height ${exp.h}, got ${vh}.`);
    }

    // Glow filter rules
    const filterCount = (content.match(/<filter\b/g) || []).length;
    if (isDark) {
      if (filterCount !== 1) {
        errors.push(`${file}: dark card must have exactly 1 <filter>, found ${filterCount}.`);
      }
      if (!content.includes('filterUnits="userSpaceOnUse"')) {
        errors.push(`${file}: dark card glow filter must use filterUnits="userSpaceOnUse".`);
      }
      if (!content.includes('#B9F12F')) {
        errors.push(`${file}: dark card missing electric lime #B9F12F.`);
      }
      if (!content.includes('#F2F0E9')) {
        errors.push(`${file}: dark card missing pearl #F2F0E9.`);
      }
    }
    if (isLight) {
      if (filterCount !== 0) {
        errors.push(`${file}: light card must have 0 <filter> elements (no neon glow), found ${filterCount}.`);
      }
      if (!content.includes('#0B3048')) {
        errors.push(`${file}: light card missing midnight blue #0B3048.`);
      }
    }

    const sizeKb = (Buffer.byteLength(content, 'utf8') / 1024).toFixed(1);
    if (Number(sizeKb) > 500) {
      warnings.push(`${file}: large SVG (${sizeKb} KB).`);
    }
  }

  // README checks
  const readme = await fs.readFile(README_PATH, 'utf8');
  const srcMatches = [...readme.matchAll(/src(?:set)?="(profile\/cards\/[^"]+\.svg)"/g)].map((m) => m[1]);
  for (const rel of srcMatches) {
    const abs = path.join(ROOT_DIR, rel);
    try {
      await fs.access(abs);
    } catch {
      errors.push(`README references missing file: ${rel}`);
    }
  }
  const imgTags = [...readme.matchAll(/<img\b[^>]*>/g)];
  for (const [tag] of imgTags) {
    if (!/alt="[^"]{3,}"/.test(tag)) {
      errors.push(`README <img> missing meaningful alt text: ${tag}`);
    }
  }
  if (/mailto:|linkedin\.com|instagram\.com/i.test(readme)) {
    errors.push('README contains disabled link (email/LinkedIn/Instagram).');
  }

  console.log(`[validate] Checked ${svgFiles.length} SVG cards and README.md (${srcMatches.length} asset refs, ${imgTags.length} <img> tags).`);
  for (const w of warnings) console.warn(`[validate][WARN] ${w}`);
  if (errors.length > 0) {
    for (const e of errors) console.error(`[validate][FAIL] ${e}`);
    process.exit(1);
  }
  console.log('[validate] All checks passed!');
}

main().catch((err) => {
  console.error('[validate] Fatal error:', err);
  process.exit(1);
});
