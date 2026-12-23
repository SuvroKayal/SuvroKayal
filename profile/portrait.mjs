import fs from 'node:fs/promises';
import path from 'node:path';
import sharp from 'sharp';

/**
 * Marching squares edge lookup table (standard 16-case bitmask).
 * Corners (bit weights):
 *   TL = 8, TR = 4, BR = 2, BL = 1
 * Edges:
 *   0 = top, 1 = right, 2 = bottom, 3 = left
 */
const MARCHING_SEGMENTS = {
  0: [],
  1: [[3, 2]],
  2: [[2, 1]],
  3: [[3, 1]],
  4: [[0, 1]],
  5: [[3, 0], [2, 1]],
  6: [[0, 2]],
  7: [[3, 0]],
  8: [[0, 3]],
  9: [[0, 2]],
  10: [[0, 1], [3, 2]],
  11: [[0, 1]],
  12: [[1, 3]],
  13: [[1, 2]],
  14: [[2, 3]],
  15: []
};

function interpolateEdge(edge, x, y, vTL, vTR, vBR, vBL, level) {
  const lerp = (a, b) => {
    const d = b - a;
    if (Math.abs(d) < 1e-6) return 0.5;
    return Math.max(0, Math.min(1, (level - a) / d));
  };
  switch (edge) {
    case 0: return [x + lerp(vTL, vTR), y];
    case 1: return [x + 1, y + lerp(vTR, vBR)];
    case 2: return [x + lerp(vBL, vBR), y + 1];
    case 3: return [x, y + lerp(vTL, vBL)];
    default: return [x + 0.5, y + 0.5];
  }
}

/**
 * Self-implemented marching squares contour extractor.
 */
export function marchingSquares(field, width, height, level) {
  const segments = [];

  for (let y = 0; y < height - 1; y++) {
    const row0 = y * width;
    const row1 = (y + 1) * width;
    for (let x = 0; x < width - 1; x++) {
      const vTL = field[row0 + x];
      const vTR = field[row0 + x + 1];
      const vBR = field[row1 + x + 1];
      const vBL = field[row1 + x];

      let mask = 0;
      if (vTL >= level) mask |= 8;
      if (vTR >= level) mask |= 4;
      if (vBR >= level) mask |= 2;
      if (vBL >= level) mask |= 1;

      const pairs = MARCHING_SEGMENTS[mask];
      if (!pairs.length) continue;

      for (const [e1, e2] of pairs) {
        const p1 = interpolateEdge(e1, x, y, vTL, vTR, vBR, vBL, level);
        const p2 = interpolateEdge(e2, x, y, vTL, vTR, vBR, vBL, level);
        segments.push([p1, p2]);
      }
    }
  }

  return stitchSegments(segments);
}

function pointKey(p) {
  return `${Math.round(p[0] * 4)},${Math.round(p[1] * 4)}`;
}

function stitchSegments(segments) {
  const adj = new Map();
  const used = new Uint8Array(segments.length);

  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    const ka = pointKey(a);
    const kb = pointKey(b);
    if (!adj.has(ka)) adj.set(ka, []);
    if (!adj.has(kb)) adj.set(kb, []);
    adj.get(ka).push({ i, end: 0 });
    adj.get(kb).push({ i, end: 1 });
  }

  const polylines = [];

  for (let startIdx = 0; startIdx < segments.length; startIdx++) {
    if (used[startIdx]) continue;
    used[startIdx] = 1;
    const line = [segments[startIdx][0], segments[startIdx][1]];

    let extended = true;
    while (extended) {
      extended = false;
      const tailKey = pointKey(line[line.length - 1]);
      const candidates = adj.get(tailKey);
      if (!candidates) break;
      for (const c of candidates) {
        if (used[c.i]) continue;
        used[c.i] = 1;
        const nextPt = c.end === 0 ? segments[c.i][1] : segments[c.i][0];
        line.push(nextPt);
        extended = true;
        break;
      }
    }

    extended = true;
    while (extended) {
      extended = false;
      const headKey = pointKey(line[0]);
      const candidates = adj.get(headKey);
      if (!candidates) break;
      for (const c of candidates) {
        if (used[c.i]) continue;
        used[c.i] = 1;
        const prevPt = c.end === 0 ? segments[c.i][1] : segments[c.i][0];
        line.unshift(prevPt);
        extended = true;
        break;
      }
    }

    polylines.push(line);
  }

  return polylines;
}

function polylineLength(pts) {
  let len = 0;
  for (let i = 1; i < pts.length; i++) {
    len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  return len;
}

function polylineBounds(pts) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [x, y] of pts) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY, cx: (minX + maxX) * 0.5, cy: (minY + maxY) * 0.5 };
}

function perpendicularDistance(pt, a, b) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const denom = Math.hypot(dx, dy);
  if (denom < 1e-6) return Math.hypot(pt[0] - a[0], pt[1] - a[1]);
  return Math.abs(dy * pt[0] - dx * pt[1] + b[0] * a[1] - b[1] * a[0]) / denom;
}

/**
 * Ramer-Douglas-Peucker polyline simplification.
 */
export function rdpSimplify(pts, epsilon) {
  if (pts.length <= 2) return pts;
  let maxDist = 0;
  let index = 0;
  const first = pts[0];
  const last = pts[pts.length - 1];

  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpendicularDistance(pts[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }

  if (maxDist > epsilon) {
    const left = rdpSimplify(pts.slice(0, index + 1), epsilon);
    const right = rdpSimplify(pts.slice(index), epsilon);
    return left.slice(0, -1).concat(right);
  }
  return [first, last];
}

function pointsToSmoothSvgPath(pts, scale, offsetX, offsetY) {
  if (pts.length < 2) return '';
  const tx = (x) => (x * scale + offsetX).toFixed(1);
  const ty = (y) => (y * scale + offsetY).toFixed(1);

  if (pts.length === 2) {
    return `M${tx(pts[0][0])} ${ty(pts[0][1])} L${tx(pts[1][0])} ${ty(pts[1][1])}`;
  }

  let d = `M${tx(pts[0][0])} ${ty(pts[0][1])}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) * 0.5;
    const my = (pts[i][1] + pts[i + 1][1]) * 0.5;
    d += ` Q${tx(pts[i][0])} ${ty(pts[i][1])} ${tx(mx)} ${ty(my)}`;
  }
  const last = pts[pts.length - 1];
  d += ` L${tx(last[0])} ${ty(last[1])}`;
  return d;
}

/**
 * Flood-fill from image edges to detect connected pale, unsaturated background
 * pixels while preserving the white shirt inside the silhouette.
 */
function buildForegroundMask(data, width, height, channels) {
  const mask = new Float32Array(width * height);
  mask.fill(1);

  const visited = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let head = 0;
  let tail = 0;

  const isBgPixel = (idx) => {
    const off = idx * channels;
    const r = data[off];
    const g = data[off + 1];
    const b = data[off + 2];
    const a = channels === 4 ? data[off + 3] : 255;
    if (a < 180) return true;

    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    const sat = maxC === 0 ? 0 : (maxC - minC) / maxC;
    return lum >= 0.72 && sat <= 0.18;
  };

  const seed = (x, y) => {
    const idx = y * width + x;
    if (visited[idx] || !isBgPixel(idx)) return;
    visited[idx] = 1;
    mask[idx] = 0;
    queue[tail++] = idx;
  };

  for (let x = 0; x < width; x++) seed(x, 0);
  for (let y = 1; y < height; y++) {
    seed(0, y);
    seed(width - 1, y);
  }
  // Only seed bottom outer corners so a white shirt touching the bottom edge is preserved.
  const cornerSpan = Math.floor(width * 0.12);
  for (let x = 0; x < cornerSpan; x++) {
    seed(x, height - 1);
    seed(width - 1 - x, height - 1);
  }

  while (head < tail) {
    const idx = queue[head++];
    const x = idx % width;
    const y = (idx - x) / width;

    const tryPush = (nx, ny) => {
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) return;
      const nIdx = ny * width + nx;
      if (visited[nIdx] || !isBgPixel(nIdx)) return;
      visited[nIdx] = 1;
      mask[nIdx] = 0;
      queue[tail++] = nIdx;
    };

    tryPush(x + 1, y);
    tryPush(x - 1, y);
    tryPush(x, y + 1);
    tryPush(x, y - 1);
  }

  return mask;
}

function hasActualTransparency(data, channels) {
  if (channels < 4) return false;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] < 220) return true;
  }
  return false;
}

function boxBlur(field, width, height, radius = 1) {
  const out = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let sum = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -radius; dx <= radius; dx++) {
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          sum += field[ny * width + nx];
          count += 1;
        }
      }
      out[y * width + x] = count > 0 ? sum / count : field[y * width + x];
    }
  }
  return out;
}

/**
 * Trace a portrait PNG/JPG photograph into simplified, smoothed SVG line paths.
 * Throws if the portrait file is missing (never fabricates a replacement face).
 */
export async function tracePortrait({
  imagePath,
  traceWidth = 360,
  featureThreshold = 0.36,
  lipDeltaThreshold = 0.30,
  targetHeight = 400
}) {
  await fs.access(imagePath);

  const image = sharp(imagePath).rotate().resize({ width: traceWidth, withoutEnlargement: false });
  const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const { width, height, channels } = info;

  const transparent = hasActualTransparency(data, channels);
  const fgMask = new Float32Array(width * height);
  if (transparent) {
    for (let i = 0; i < width * height; i++) {
      fgMask[i] = data[i * channels + 3] >= 128 ? 1 : 0;
    }
  } else {
    fgMask.set(buildForegroundMask(data, width, height, channels));
  }

  const lumRaw = new Float32Array(width * height);
  const lipRaw = new Float32Array(width * height);
  let colorDeltaMax = 0;

  for (let i = 0; i < width * height; i++) {
    const off = i * channels;
    const r = data[off] / 255;
    const g = data[off + 1] / 255;
    const b = data[off + 2] / 255;
    lumRaw[i] = 0.299 * r + 0.587 * g + 0.114 * b;
    const diff = Math.max(Math.abs(r - g), Math.abs(g - b));
    if (diff > colorDeltaMax) colorDeltaMax = diff;
    lipRaw[i] = fgMask[i] > 0.5 ? Math.max(0, r - g) : 0;
  }

  const isMonochrome = colorDeltaMax < 0.08;
  const lumBlur = boxBlur(lumRaw, width, height, 1);

  for (let i = 0; i < width * height; i++) {
    if (fgMask[i] < 0.5) lumBlur[i] = 1.0;
  }

  // Filter out edge-hugging background shadow stripes (e.g. window blinds on left edge)
  const isBackgroundNoise = (pts) => {
    const b = polylineBounds(pts);
    const inUpperLeftWall = b.maxX < width * 0.26 && b.maxY < height * 0.62;
    const inUpperRightWall = b.minX > width * 0.78 && b.maxY < height * 0.48;
    return inUpperLeftWall || inUpperRightWall;
  };

  const outlineContours = marchingSquares(fgMask, width, height, 0.5);
  const featureContours = marchingSquares(lumBlur, width, height, featureThreshold);
  // On monochrome photos, add subtle midtone contour in the central face/collar region
  // so eyes, nose bridge, lips, jawline, and white shirt collar stay crisp and recognizable.
  const midContours = isMonochrome ? marchingSquares(lumBlur, width, height, 0.52) : [];
  const lipContours = !isMonochrome ? marchingSquares(lipRaw, width, height, lipDeltaThreshold) : [];

  const scale = Math.min((targetHeight * 0.94) / height, (targetHeight * 0.94) / width);
  const drawW = width * scale;
  const drawH = height * scale;
  const offsetX = (targetHeight - drawW) * 0.5;
  const offsetY = (targetHeight - drawH) * 0.5;

  const collected = [];
  const pushContours = (contours, layer, minLen, epsilon, maxCount, extraFilter = null) => {
    const items = [];
    for (const rawPts of contours) {
      if (polylineLength(rawPts) < minLen) continue;
      if (extraFilter && !extraFilter(rawPts)) continue;
      const simplified = rdpSimplify(rawPts, epsilon);
      if (simplified.length < 2) continue;
      const d = pointsToSmoothSvgPath(simplified, scale, offsetX, offsetY);
      if (!d) continue;
      const yAvg = simplified.reduce((s, p) => s + p[1], 0) / simplified.length;
      const len = polylineLength(simplified);
      items.push({ layer, d, yAvg, len });
    }
    items.sort((a, b) => b.len - a.len);
    for (const item of items.slice(0, maxCount)) {
      collected.push({ layer: item.layer, d: item.d, yAvg: item.yAvg });
    }
  };

  pushContours(outlineContours, 'outline', 40, 1.4, 10, (pts) => !isBackgroundNoise(pts));
  pushContours(featureContours, 'feature', 18, 1.2, 55, (pts) => !isBackgroundNoise(pts));

  if (isMonochrome) {
    pushContours(midContours, 'outline', 22, 1.2, 18, (pts) => {
      const b = polylineBounds(pts);
      // Keep clean midtone detail focused on head, face, shoulders, and shirt collar.
      return !isBackgroundNoise(pts) && b.cx > width * 0.22 && b.cx < width * 0.78 && b.cy > height * 0.14;
    });
  } else {
    pushContours(lipContours, 'lip', 8, 0.9, 14);
  }

  collected.sort((a, b) => a.yAvg - b.yAvg);

  return {
    isPlaceholder: false,
    isMonochrome,
    hasTransparency: transparent,
    width: targetHeight,
    height: targetHeight,
    sourcePath: path.normalize(imagePath),
    paths: collected
  };
}
