// The ocean's real surface currents (Dec 20, 2026): OSCAR's satellite-derived currents (Earth & Space Research, NASA;
// via NOAA CoastWatch), one 5-day picture a month through 2012, averaged, at 1 degree (ocean/currents.json): the Gulf
// Stream, the Kuroshio, the equatorial currents, the Antarctic Circumpolar Current and the rest. Used by ocean.js,
// where they carry the sea's warmth that feeds the weather. (Drawings of the currents on the globe were tried on
// Dec 20 and taken off at the owner's request.)
let field = null, loading = null;
export function load() {
  return loading || (loading = fetch("/ocean/currents.json").then((r) => r.json()).then((d) => {
    const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const u = new Int8Array(dec(d.u).buffer), v = new Int8Array(dec(d.v).buffer), m = dec(d.mask);
    const ocean = [];
    for (let k = 0; k < d.w * d.h; k++) if (m[k >> 3] & (1 << (k & 7))) ocean.push(k);
    field = { ...d, u, v, m, ocean };
    return field;
  }).catch(() => null));
}
const wet = (k) => field.m[k >> 3] & (1 << (k & 7));

// the real usual current at a place (m/s east, north), bilinear over the ocean cells; null on land
export function real(lat, lon, out) {
  const f = field, x = ((lon - f.lon0) % 360 + 360) % 360 / f.step, y = (f.lat0 - lat) / f.step;
  if (y < 0 || y > f.h - 1) return null;
  const i0 = Math.floor(x), j0 = Math.floor(y), fx = x - i0, fy = y - j0;
  let su = 0, sv = 0, sw = 0;
  for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
    const j = Math.min(f.h - 1, j0 + dj), i = (i0 + di) % f.w, k = j * f.w + i;
    if (!wet(k)) continue;
    const w = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy);
    su += w * f.u[k]; sv += w * f.v[k]; sw += w;
  }
  if (sw < 0.35) return null;
  out[0] = su / sw * f.q; out[1] = sv / sw * f.q;
  return out;
}
