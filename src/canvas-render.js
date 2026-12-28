// 純 JavaScript 伺服器端畫布算圖與 PNG 編碼器（零原生套件依賴）
// 支援 pen / eraser / fill / line / rect / rect_fill / circle / circle_fill / undo / clear
import zlib from 'node:zlib';

export const CANVAS_W = 800;
export const CANVAS_H = 600;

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
  ihdr[8] = 8;
  ihdr[9] = 2;
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const rowOut = y * stride;
    raw[rowOut] = 0;
    const rowIn = y * width * 4;
    for (let x = 0; x < width; x++) {
      const si = rowIn + x * 4;
      const di = rowOut + 1 + x * 3;
      raw[di] = rgba[si];
      raw[di + 1] = rgba[si + 1];
      raw[di + 2] = rgba[si + 2];
    }
  }

  const compressed = zlib.deflateSync(raw, { level: 3 });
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

function drawSegment(rgba, w, h, ax, ay, bx, by, radius, r, g, b) {
  const dist = Math.hypot(bx - ax, by - ay);
  const stepSize = Math.max(0.75, radius * 0.45);
  const steps = Math.max(1, Math.ceil(dist / stepSize));
  for (let s = 0; s <= steps; s++) {
    const t = s / steps;
    drawDisc(rgba, w, h, ax + (bx - ax) * t, ay + (by - ay) * t, radius, r, g, b);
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

    drawSegment(rgba, w, h, ax, ay, bx, by, radius, r, g, b);
  }
}

function drawShape(rgba, w, h, action, scale) {
  if (!action.from || !action.to) return;
  const [r, g, b] = parseHexColor(action.color);
  const x1 = action.from[0] * scale;
  const y1 = action.from[1] * scale;
  const x2 = action.to[0] * scale;
  const y2 = action.to[1] * scale;
  const radius = Math.max(1, ((action.size || 6) * scale) / 2);

  if (action.tool === 'line') {
    drawSegment(rgba, w, h, x1, y1, x2, y2, radius, r, g, b);
    return;
  }

  const minX = Math.min(x1, x2);
  const maxX = Math.max(x1, x2);
  const minY = Math.min(y1, y2);
  const maxY = Math.max(y1, y2);

  if (action.tool === 'rect') {
    drawSegment(rgba, w, h, minX, minY, maxX, minY, radius, r, g, b);
    drawSegment(rgba, w, h, maxX, minY, maxX, maxY, radius, r, g, b);
    drawSegment(rgba, w, h, maxX, maxY, minX, maxY, radius, r, g, b);
    drawSegment(rgba, w, h, minX, maxY, minX, minY, radius, r, g, b);
    return;
  }

  if (action.tool === 'rect_fill') {
    const ix0 = Math.max(0, Math.floor(minX));
    const ix1 = Math.min(w - 1, Math.ceil(maxX));
    const iy0 = Math.max(0, Math.floor(minY));
    const iy1 = Math.min(h - 1, Math.ceil(maxY));
    for (let y = iy0; y <= iy1; y++) {
      const row = y * w;
      for (let x = ix0; x <= ix1; x++) {
        const idx = (row + x) * 4;
        rgba[idx] = r;
        rgba[idx + 1] = g;
        rgba[idx + 2] = b;
        rgba[idx + 3] = 255;
      }
    }
    return;
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const rx = Math.max(0.5, (maxX - minX) / 2);
  const ry = Math.max(0.5, (maxY - minY) / 2);

  if (action.tool === 'circle_fill') {
    const ix0 = Math.max(0, Math.floor(minX));
    const ix1 = Math.min(w - 1, Math.ceil(maxX));
    const iy0 = Math.max(0, Math.floor(minY));
    const iy1 = Math.min(h - 1, Math.ceil(maxY));
    for (let y = iy0; y <= iy1; y++) {
      const dy = (y - cy) / ry;
      const dy2 = dy * dy;
      const row = y * w;
      for (let x = ix0; x <= ix1; x++) {
        const dx = (x - cx) / rx;
        if (dx * dx + dy2 <= 1) {
          const idx = (row + x) * 4;
          rgba[idx] = r;
          rgba[idx + 1] = g;
          rgba[idx + 2] = b;
          rgba[idx + 3] = 255;
        }
      }
    }
    return;
  }

  if (action.tool === 'circle') {
    const perim = Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry)));
    const segs = Math.min(240, Math.max(36, Math.ceil(perim / Math.max(1.5, radius * 0.8))));
    let px = cx + rx;
    let py = cy;
    for (let i = 1; i <= segs; i++) {
      const ang = (i / segs) * Math.PI * 2;
      const nx = cx + Math.cos(ang) * rx;
      const ny = cy + Math.sin(ang) * ry;
      drawSegment(rgba, w, h, px, py, nx, ny, radius, r, g, b);
      px = nx;
      py = ny;
    }
  }
}

// 回傳填到的格數與有沒有碰到畫布邊緣；dry 只計算、不上色
function floodFill(rgba, w, h, sx, sy, hex, dry = false) {
  const x = Math.min(w - 1, Math.max(0, Math.round(sx)));
  const y = Math.min(h - 1, Math.max(0, Math.round(sy)));
  const [fr, fg, fb] = parseHexColor(hex);
  const start = y * w + x;
  const sIdx = start * 4;
  const tr = rgba[sIdx];
  const tg = rgba[sIdx + 1];
  const tb = rgba[sIdx + 2];
  if (tr === fr && tg === fg && tb === fb) return { count: 0, edge: false };

  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  let count = 0;
  let edge = false;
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
    if (!dry) {
      rgba[idx] = fr;
      rgba[idx + 1] = fg;
      rgba[idx + 2] = fb;
      rgba[idx + 3] = 255;
    }

    count++;
    const px = pos % w;
    if (px === 0 || px === w - 1 || pos < w || pos >= w * (h - 1)) edge = true;
    if (px > 0 && !seen[pos - 1]) { seen[pos - 1] = 1; stack[sp++] = pos - 1; }
    if (px < w - 1 && !seen[pos + 1]) { seen[pos + 1] = 1; stack[sp++] = pos + 1; }
    if (pos >= w && !seen[pos - w]) { seen[pos - w] = 1; stack[sp++] = pos - w; }
    if (pos < w * (h - 1) && !seen[pos + w]) { seen[pos + w] = 1; stack[sp++] = pos + w; }
  }
  return { count, edge };
}

const INK_TOOLS = new Set(['pen', 'fill', 'line', 'rect', 'rect_fill', 'circle', 'circle_fill']);
const SHAPE_TOOLS = new Set(['line', 'rect', 'rect_fill', 'circle', 'circle_fill']);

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
    else if (INK_TOOLS.has(a.tool)) ink = true;
  }
  if (partial && INK_TOOLS.has(partial.action.tool) && partial.progress > 0.05) {
    ink = true;
  }
  return ink;
}

// 每一輪（每個 actions 陣列）、每種縮放各留一份已畫好的底圖，下次只補畫新增的筆畫。
// 否則每位 AI 每次看圖都從第一筆重算，主機慢的時候會讓全房的即時同步一起停住
const baseCache = new WeakMap(); // actions -> Map<scale, { ids, rgba }>

function paint(rgba, w, h, a, scale) {
  if (a.tool === 'clear') clearBuffer(rgba);
  else if (a.tool === 'fill') floodFill(rgba, w, h, a.at[0] * scale, a.at[1] * scale, a.color);
  else if (SHAPE_TOOLS.has(a.tool)) drawShape(rgba, w, h, a, scale);
  else drawStroke(rgba, w, h, a, scale, 1);
}

const insidePolygon = ([x, y], pts) => pts.reduce((inside, [x1, y1], i) => {
  const [x2, y2] = pts.at(i - 1);
  return (y1 > y) !== (y2 > y) && x < ((x2 - x1) * (y - y1)) / (y2 - y1) + x1 ? !inside : inside;
}, false);

const LEAK_AREA = 0.25; // 碰到畫布邊緣又超過這個比例，才當作顏色漏出去（人物的身體本來就常常畫到邊）

// AI 常常輪廓頭尾沒接起來就用油漆桶，顏色漏出去會把整張圖蓋掉。
// 先試著把輪廓接起來；還是會漏、又不像是在塗背景，就不要這一筆
export function containFills(actions, added, scale = 0.5) {
  const w = Math.round(CANVAS_W * scale);
  const h = Math.round(CANVAS_H * scale);
  const { done } = resolveVisibleActions(actions, Infinity);
  const rgba = new Uint8Array(w * h * 4);
  clearBuffer(rgba);
  for (const a of done) paint(rgba, w, h, a, scale);
  let blank = !done.length;
  const out = [];

  for (const a of added) {
    if (a.tool === 'fill') {
      const [x, y] = a.at;
      const spread = buf => {
        const { count, edge } = floodFill(buf, w, h, x * scale, y * scale, a.color, true);
        return edge ? count / (w * h) : 0;
      };
      const area = spread(rgba);
      if (area >= LEAK_AREA && !blank) {
        const open = out.findLast(o => o.tool === 'pen' && o.points.length > 2 && insidePolygon(a.at, o.points));
        const seal = open && { tool: 'line', color: open.color, size: open.size, from: open.points.at(-1), to: open.points[0] };
        const sealed = seal && rgba.slice();
        if (sealed) paint(sealed, w, h, seal, scale);
        if (sealed && spread(sealed) < LEAK_AREA) {
          out.push(seal);
          paint(rgba, w, h, seal, scale);
        } else {
          const nearEdge = Math.min(x, y, CANVAS_W - x, CANVAS_H - y) <= 60;
          const [r, g, b] = parseHexColor(a.color);
          const light = 0.299 * r + 0.587 * g + 0.114 * b >= 140;
          if (!nearEdge || !(light || area < 0.45)) continue;
        }
      }
    }
    blank = false;
    out.push(a);
    paint(rgba, w, h, a, scale);
  }
  return out;
}

function renderDone(actions, done, w, h, scale) {
  const byScale = baseCache.get(actions) || new Map();
  baseCache.set(actions, byScale);
  let base = byScale.get(scale);
  if (!base || base.ids.length > done.length || base.ids.some((id, i) => done[i].id !== id)) {
    base = { ids: [], rgba: new Uint8Array(w * h * 4) };
    clearBuffer(base.rgba);
    byScale.set(scale, base);
  }
  const { rgba } = base;
  for (const a of done.slice(base.ids.length)) paint(rgba, w, h, a, scale);
  base.ids = done.map(a => a.id);
  return rgba;
}

export function renderCanvasToPng(actions, atTime = Date.now(), scale = 0.5) {
  const w = Math.round(CANVAS_W * scale);
  const h = Math.round(CANVAS_H * scale);
  const { done, partial } = resolveVisibleActions(actions, atTime);
  let rgba = renderDone(actions, done, w, h, scale);
  if (partial) {
    rgba = rgba.slice(); // 畫到一半的筆畫不能留在底圖裡
    if (partial.action.tool === 'pen' || partial.action.tool === 'eraser') {
      drawStroke(rgba, w, h, partial.action, scale, partial.progress);
    } else if (SHAPE_TOOLS.has(partial.action.tool)) {
      drawShape(rgba, w, h, partial.action, scale);
    }
  }

  return encodePngRgb(w, h, rgba);
}
