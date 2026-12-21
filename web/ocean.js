// The ocean's warmth and the weather (Dec 20, 2026): a simple model of the sea surface's temperature, run with the
// simulated sky (weather.js, skysim.js), so the currents feed back into the weather. Each sea cell (2.5 degrees, the
// sky's grid) holds how much warmer or cooler than usual its surface is (the anomaly, degrees C); the usual itself
// is already in the sky's real monthly climate. Every 6 hours of weather:
//   - the currents carry it (the real surface currents, OSCAR; see currents.js)
//   - it fades back toward usual over about 60 days (the surface layer trading heat with the air)
//   - El Nino and La Nina: the equatorial Pacific is held near the simulation's index (it is defined as the sea
//     surface anomaly there, Nino 3.4, 5S-5N 170W-120W)
//   - wind: winds stronger than usual stir up cooler water and draw off heat, calmer ones let it warm (about 0.004 C
//     a day for each m/s; 10 m/s more wind over a 50 m surface layer is about 100 W/m2 more heat lost)
//   - tropical storms leave a cold wake: up to about 3 C cooler along their path, as real ones do
// And back to the weather (skysim.js): warmer water than usual makes tropical storms likelier to form (x1.5 per
// degree) and stronger (8% deeper per degree: potential intensity rises about 5-10% a degree), and lifts more air over
// warm tropical seas (more cloud and rain). El Nino also cuts Atlantic hurricanes and adds eastern Pacific ones
// (wind shear; Gray 1984). A simple model: the sizes are set from physical rules of thumb, not fitted.
import { NX, NY, LAT0, DEG, setOcean } from "/skysim.js";
import { load, real } from "/currents.js";

const STEP = 6;                       // hours per ocean step
const TAU = 60 * 24;                  // hours to fade back to usual
const ENSO_TAU = 5 * 24;              // hours for the equatorial Pacific to follow the index (fast, so the fading to usual can't hold it below)
const WIND_COOL = 0.004 / 24;         // C per hour per m/s of wind above usual
const WAKE = 1.5 / 24;                // C per hour under a strong tropical storm
const N = NX * NY;
const A = new Float32Array(N), U = new Float32Array(N), V = new Float32Array(N), wet = new Uint8Array(N), tmp = new Float32Array(N);
const typ = new Float32Array(N).fill(NaN);   // each cell's typical wind speed lately (about a month), to judge "stronger than usual"
let ready = false, enso = 0, acc = 0;
const latOf = (j) => LAT0 + DEG * j, lonOf = (i) => -180 + DEG * i;

export function setEnso(x) { if (typeof x === "number") enso = Math.max(-2.5, Math.min(3, x)); }

load().then((f) => {
  if (!f) return;
  const o = [0, 0];
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i, r = real(latOf(j), lonOf(i), o);
    if (r) { wet[k] = 1; U[k] = r[0]; V[k] = r[1]; }
  }
  ready = true;
  setOcean({ anomaly: (k) => (wet[k] ? A[k] : 0), at, get enso() { return enso; } });
});

function at(lat, lon) {
  const y = (lat - LAT0) / DEG, x = ((lon + 180) % 360 + 360) % 360 / DEG;
  const j = Math.max(0, Math.min(NY - 1, Math.round(y))), i = Math.round(x) % NX, k = j * NX + i;
  return wet[k] ? A[k] : 0;
}
function sample(lat, lon) {                           // bilinear, land counting as usual
  const y = Math.max(0, Math.min(NY - 1.001, (lat - LAT0) / DEG)), x = ((lon + 180) % 360 + 360) % 360 / DEG;
  const j = Math.floor(y), i = Math.floor(x) % NX, fy = y - j, fx = x - Math.floor(x), i1 = (i + 1) % NX;
  const g = (jj, ii) => (wet[jj * NX + ii] ? A[jj * NX + ii] : 0);
  return (g(j, i) * (1 - fx) + g(j, i1) * fx) * (1 - fy) + (g(j + 1, i) * (1 - fx) + g(j + 1, i1) * fx) * fy;
}

// h hours of weather have passed in the sky
export function stepOcean(h, sky) {
  if (!ready) return;
  acc += h;
  while (acc >= STEP) { acc -= STEP; step(STEP, sky); }
}

function step(h, sky) {
  const sec = h * 3600, fade = Math.exp(-h / TAU), follow = 1 - Math.exp(-h / ENSO_TAU);
  // carried by the currents: each cell takes what was upstream
  for (let j = 0; j < NY; j++) {
    const la = latOf(j), c = Math.max(0.15, Math.cos(la * Math.PI / 180));
    for (let i = 0; i < NX; i++) {
      const k = j * NX + i;
      if (!wet[k]) { tmp[k] = 0; continue; }
      tmp[k] = sample(la - V[k] * sec / 111000, lonOf(i) - U[k] * sec / (111000 * c));
    }
  }
  const W = sky && sky.W, C = sky && sky.climW;
  for (let j = 0; j < NY; j++) {
    const la = latOf(j);
    for (let i = 0; i < NX; i++) {
      const k = j * NX + i;
      if (!wet[k]) { A[k] = 0; continue; }
      let a = tmp[k] * fade;
      if (W && C) {
        // stronger winds than usual cool the surface, calmer ones let it warm. "Usual" is the cell's own recent
        // average wind speed: the month's average flow is smoother than any day's weather, so against it the
        // winds always looked strong and the whole sea drifted cold
        const sp = Math.hypot(W.U[k], W.V[k]);
        if (Number.isNaN(typ[k])) typ[k] = sp;
        typ[k] += (sp - typ[k]) * (1 - Math.exp(-h / (30 * 24)));
        a -= WIND_COOL * Math.max(-8, Math.min(15, sp - typ[k])) * h;
      }
      // El Nino / La Nina: the equatorial Pacific (about 160E to 80W, strongest around 130W) follows the index
      const lo = ((lonOf(i) % 360) + 360) % 360;
      if (lo > 150 && lo < 285) {
        const w = Math.exp(-((la / 9) ** 2)) * Math.exp(-(((lo - 220) / 55) ** 2));
        a += (enso * Math.min(1, 1.3 * w) - a) * follow * Math.min(1, w * 1.5);   // the Nino 3.4 box itself at the index
      }
      A[k] = Math.max(-4, Math.min(4, a));
    }
  }
  // tropical storms' cold wakes
  if (sky) for (const s of sky.systems) {
    if (s.kind !== "tc" || !s.depth) continue;
    const strength = Math.min(1.5, -s.depth / 40), rd = s.r * 0.6 / 111;
    const j0 = Math.max(0, Math.floor((s.lat - rd - LAT0) / DEG)), j1 = Math.min(NY - 1, Math.ceil((s.lat + rd - LAT0) / DEG));
    for (let j = j0; j <= j1; j++) {
      const c = Math.max(0.2, Math.cos(latOf(j) * Math.PI / 180)), span = rd / c;
      for (let ii = Math.floor((s.lon - span + 180) / DEG); ii <= Math.ceil((s.lon + span + 180) / DEG); ii++) {
        const i = ((ii % NX) + NX) % NX, k = j * NX + i;
        if (wet[k]) A[k] = Math.max(-3, A[k] - WAKE * h * strength);
      }
    }
  }
}

// for checking: the warmest and coolest cells and the average, and the equatorial Pacific
export function oceanStats() {
  if (!ready) return null;
  let lo = 0, hi = 0, s = 0, n = 0, nino = 0, nn = 0;
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const k = j * NX + i; if (!wet[k]) continue;
    lo = Math.min(lo, A[k]); hi = Math.max(hi, A[k]); s += A[k]; n++;
    const la = latOf(j), lo2 = ((lonOf(i) % 360) + 360) % 360;
    if (Math.abs(la) <= 5 && lo2 >= 190 && lo2 <= 240) { nino += A[k]; nn++; }
  }
  return { coolest: +lo.toFixed(2), warmest: +hi.toFixed(2), average: +(s / n).toFixed(3), nino34: nn ? +(nino / nn).toFixed(2) : null, enso };
}
