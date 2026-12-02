// Is a point (lon, lat) inside a country outline ring? A plain even-odd test breaks on outlines that cross the
// 180° line (Fiji, Russia's far east, the Aleutians): their edges jump from +180 to -180 and wrap the whole world,
// so a thin band of latitude all round the globe tested as "inside" (Brazil's towns at Fiji's latitude took
// Fiji's colour). Here such a ring is unwrapped into one continuous run of longitudes and tested at x, x+360, x-360.
// Rings round a pole (Antarctica) don't close when unwrapped; those are tested as they are.

const cache = new WeakMap();

function unwrap(r) {                       // r: flat [lon, lat, lon, lat, ...]
  let jump = false;
  for (let i = 2; i < r.length; i += 2) if (Math.abs(r[i] - r[i - 2]) > 180) { jump = true; break; }
  if (!jump) return r;
  const u = new Float64Array(r.length);
  let ox = 0, prev = r[0];
  u[0] = r[0]; u[1] = r[1];
  for (let i = 2; i < r.length; i += 2) {
    let x = r[i] + ox;
    if (x - prev > 180) { ox -= 360; x -= 360; } else if (prev - x > 180) { ox += 360; x += 360; }
    u[i] = x; u[i + 1] = r[i + 1]; prev = x;
  }
  return Math.abs(u[u.length - 2] - u[0]) > 180 ? r : u;   // went round a pole: leave it
}

function even(x, y, r) {
  let c = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

export function inRing(x, y, ring) {
  let u = cache.get(ring);
  if (!u) { u = unwrap(ring); cache.set(ring, u); }
  if (u === ring) return even(x, y, ring);
  return even(x, y, u) || even(x + 360, y, u) || even(x - 360, y, u);
}

// the same for a ring of [lon, lat] pairs
const pcache = new WeakMap();
export function inPairRing(x, y, ring) {
  let f = pcache.get(ring);
  if (!f) { f = new Float64Array(ring.length * 2); ring.forEach(([a, b], i) => { f[i * 2] = a; f[i * 2 + 1] = b; }); pcache.set(ring, f); }
  return inRing(x, y, f);
}

// a box round a ring that knows about the 180° line: [west, east, south, north], east may pass 180
export function ringBox(ring) {
  let u = cache.get(ring);
  if (!u) { u = unwrap(ring); cache.set(ring, u); }
  let a = Infinity, b = -Infinity, c = 90, d = -90;
  for (let i = 0; i < u.length; i += 2) { a = Math.min(a, u[i]); b = Math.max(b, u[i]); c = Math.min(c, u[i + 1]); d = Math.max(d, u[i + 1]); }
  return [a, b, c, d];
}
export const inBox = ([a, b, c, d], x, y) => y >= c && y <= d && ((x >= a && x <= b) || (x + 360 >= a && x + 360 <= b) || (x - 360 >= a && x - 360 <= b));
