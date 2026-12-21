// 純 JavaScript 伺服器端畫布算圖與 PNG 編碼器（零原生套件依賴）
// 讓雲端主機不依賴瀏覽器截圖，隨時都能把畫布轉成 PNG 給 Gemini / OpenAI 辨識
import zlib from 'node:zlib';

export const CANVAS_W = 800;
export const CANVAS_H = 600;

// 預建 CRC32 查表（PNG chunk 校驗用）
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  }
  CRC_TABLE[n] = c >>> 0;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBuf = Buffer.from(type, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBuf, data]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([lenBuf, body, crcBuf]);
}

function encodePngRgb(width, height, rgba) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: RGB（白底無透明，檔案更小、編碼更快）
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * stride;
    raw[rowOut] = 0; // filter: None
    const rowIn = y * width * 4;
    for (let x = 0; x < width; x++) {
      const si = rowIn + x * 4;
      const di = rowOut + 1 + x * 3;
      raw[di] = rgba[si];
      raw[di + 1] = rgba[si + 1];
      raw[di + 2] = rgba[si + 2];
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', compressed),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function parseHexColor(hex) {
  const s = typeof hex === 'string' && /^#[0-9a-f]{6}$/i.test(hex) ? hex : '#000000';
  return [
    parseInt(s.slice(1, 3), 16),
    parseInt(s.slice(3, 5), 16),
    parseInt(s.slice(5, 7), 16),
  ];
}

function clearBuffer(rgba) {
  rgba.fill(255);
}

function drawDisc(rgba, w, h, cx, cy, radius, r, g, b) {
  const r2 = radius * radius;
  const x0 = Math.max(0, Math.floor(cx - radius));
  const x1 = Math.min(w - 1, Math.ceil(cx + radius));
  const y0 = Math.max(0, Math.floor(cy - radius));
  const y1 = Math.min(h - 1, Math.ceil(cy + radius));
  for (let y = y0; y <= y1; y++) {
    const dy = y - cy;
    const dy2 = dy * dy;
    const row = y * w;
    for (let x = x0; x <= x1; x++) {
      const dx = x - cx;
      if (dx * dx + dy2 <= r2) {
        const idx = (row + x) * 4;
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
      }
    }
  }
}

function drawStroke(rgba, w, h, action, scale, progress = 1) {
  const pts = action.points;
  if (!pts || !pts.length) return;
  const [r, g, b] = parseHexColor(action.tool === 'eraser' ? '#ffffff' : action.color);
  const radius = Math.max(1, (action.size * scale) / 2);

  if (pts.length === 1) {
    drawDisc(rgba, w, h, pts[0][0] * scale, pts[0][1] * scale, radius, r, g, b);
    return;
  }

  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  }
  if (total === 0) {
    drawDisc(rgba, w, h, pts[0][0] * scale, pts[0][1] * scale, radius, r, g, b);
    return;
  }

  let remaining = total * Math.min(1, Math.max(0, progress));
  const stepSize = Math.max(0.75, radius * 0.45);

  for (let i = 1; i < pts.length && remaining > 0; i++) {
    const ax = pts[i - 1][0] * scale;
    const ay = pts[i - 1][1] * scale;
    let bx = pts[i][0] * scale;
    let by = pts[i][1] * scale;
    const origSeg = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    if (origSeg === 0) continue;

    if (origSeg > remaining) {
      const k = remaining / origSeg;
      bx = ax + (bx - ax) * k;
      by = ay + (by - ay) * k;
      remaining = 0;
    } else {
      remaining -= origSeg;
    }

    const segDist = Math.hypot(bx - ax, by - ay);
    const steps = Math.max(1, Math.ceil(segDist / stepSize));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      drawDisc(rgba, w, h, ax + (bx - ax) * t, ay + (by - ay) * t, radius, r, g, b);
    }
  }
}

function floodFill(rgba, w, h, sx, sy, hex) {
  const x = Math.min(w - 1, Math.max(0, Math.round(sx)));
  const y = Math.min(h - 1, Math.max(0, Math.round(sy)));
  const [fr, fg, fb] = parseHexColor(hex);
  const start = y * w + x;
  const sIdx = start * 4;
  const tr = rgba[sIdx];
  const tg = rgba[sIdx + 1];
  const tb = rgba[sIdx + 2];
  if (tr === fr && tg === fg && tb === fb) return;

  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  stack[sp++] = start;
  seen[start] = 1;

  while (sp > 0) {
    const pos = stack[--sp];
    const idx = pos * 4;
    if (
      Math.abs(rgba[idx] - tr) +
      Math.abs(rgba[idx + 1] - tg) +
      Math.abs(rgba[idx + 2] - tb) >= 90
    ) {
      continue;
    }
    rgba[idx] = fr;
    rgba[idx + 1] = fg;
    rgba[idx + 2] = fb;
    rgba[idx + 3] = 255;

    const px = pos % w;
    if (px > 0 && !seen[pos - 1]) { seen[pos - 1] = 1; stack[sp++] = pos - 1; }
    if (px < w - 1 && !seen[pos + 1]) { seen[pos + 1] = 1; stack[sp++] = pos + 1; }
    if (pos >= w && !seen[pos - w]) { seen[pos - w] = 1; stack[sp++] = pos - w; }
    if (pos < w * (h - 1) && !seen[pos + w]) { seen[pos + w] = 1; stack[sp++] = pos + w; }
  }
}

export function resolveVisibleActions(actions, atTime = Date.now()) {
  const done = [];
  let partial = null;
  for (const a of actions || []) {
    if (a.start > atTime) break;
    if (a.end > atTime) {
      const dur = Math.max(1, a.end - a.start);
      partial = { action: a, progress: Math.min(1, Math.max(0, (atTime - a.start) / dur)) };
      break;
    }
    if (a.tool === 'undo') done.pop();
    else done.push(a);
  }
  return { done, partial };
}

export function getCanvasSignature(actions, atTime = Date.now()) {
  const { done, partial } = resolveVisibleActions(actions, atTime);
  const doneIds = done.map(a => a.id).join(',');
  const partStr = partial ? `${partial.action.id}:${Math.round(partial.progress * 10)}` : '';
  return `${doneIds}|${partStr}`;
}

export function hasVisibleInk(actions, atTime = Date.now()) {
  const { done, partial } = resolveVisibleActions(actions, atTime);
  let ink = false;
  for (const a of done) {
    if (a.tool === 'clear') ink = false;
    else if (a.tool === 'pen' || a.tool === 'fill') ink = true;
  }
  if (partial && (partial.action.tool === 'pen' || partial.action.tool === 'fill') && partial.progress > 0.05) {
    ink = true;
  }
  return ink;
}

export function renderCanvasToPng(actions, atTime = Date.now(), scale = 0.5) {
  const w = Math.round(CANVAS_W * scale);
  const h = Math.round(CANVAS_H * scale);
  const rgba = new Uint8Array(w * h * 4);
  clearBuffer(rgba);

  const { done, partial } = resolveVisibleActions(actions, atTime);
  for (const a of done) {
    if (a.tool === 'clear') clearBuffer(rgba);
    else if (a.tool === 'fill') floodFill(rgba, w, h, a.at[0] * scale, a.at[1] * scale, a.color);
    else drawStroke(rgba, w, h, a, scale, 1);
  }
  if (partial && (partial.action.tool === 'pen' || partial.action.tool === 'eraser')) {
    drawStroke(rgba, w, h, partial.action, scale, partial.progress);
  }

  return encodePngRgb(w, h, rgba);
}
