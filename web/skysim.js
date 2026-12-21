// The simulated sky's pressure and winds (Dec 14, 2026). Everything here runs on a 2.5-degree grid on the CPU; the
// clouds themselves are moved on the graphics card in weather.js.
//
// Sea-level pressure = the month's climate (the big belts and the semi-permanent highs and lows: the Azores and
// Pacific highs, the Icelandic and Aleutian lows, the Siberian winter high, the summer monsoon lows ...)
// + the weather: individual lows and highs that are born, drift, deepen and fade:
//   - mid-latitude storms, born where they really form (off the US east coast, east of the Rockies, off Japan, in
//     the Mediterranean in winter, all round the Southern Ocean), carried east by the westerlies, drifting poleward;
//   - travelling highs between them;
//   - tropical storms (hurricanes, typhoons, cyclones) in each basin's season, carried west by the trade winds,
//     turning poleward and east, weakening over land, becoming ordinary storms at higher latitudes.
// The winds blow along the lines of equal pressure (round lows anticlockwise in the north, clockwise in the
// south), turned a little toward the low; in the deep tropics, where that balance fails, the trade winds take over.
// Air rises (clouds build) in lows, along the poleward flow ahead of them and at the equator's rain belt, and sinks
// (clouds clear) in highs.
// The weather starts from today's real pressure map when the coordinator has one, and from the real satellite
// picture of the clouds; after that it is the simulation's own, its seasons following the simulated month.

export const NX = 144, NY = 72, DEG = 2.5;
export const LAT0 = -88.75;                         // grid point j: latitude LAT0 + 2.5 j; point i: longitude -180 + 2.5 i
const R = 6371;                                     // km
const OMEGA = 7.292e-5, RHO = 1.2;
const latOf = (j) => LAT0 + j * DEG, lonOf = (i) => -180 + i * DEG;
const g = (x, s) => Math.exp(-(x * x) / (2 * s * s));
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const wrapLon = (l) => ((l + 540) % 360) - 180;

// ---------------------------------------------------------------- the climate
// w = +1 in mid-January (northern winter), -1 in mid-July
const winter = (m) => Math.cos(2 * Math.PI * (m - 0.5) / 12);
// semi-permanent centres: lat, lon, hPa in January, hPa in July, radius in degrees
const CENTRES = [
  [50, 100, 22, -5, 17],      // Siberian high (winter) / Asian heat low (summer)
  [27, 72, 3, -10, 13],       // South Asian monsoon low (summer)
  [52, -175, -14, -1, 14],    // Aleutian low
  [62, -32, -13, -4, 14],     // Icelandic low
  [35, -35, 1, 7, 17],        // Azores-Bermuda high (on top of the belt)
  [34, -145, 0, 7, 17],       // North Pacific high
  [47, -105, 7, -4, 12],      // North American winter high / summer heat low
  [22, 5, 0, -5, 10],         // Saharan heat low (summer)
  [-25, 133, -6, 6, 11],      // Australia: summer heat low / winter high
  [-24, 25, -4, 4, 9],        // southern Africa
  [-18, -60, -4, 3, 10],      // South America (the Chaco low)
  [-30, -100, 3, 2, 16],      // South Pacific high
  [-30, -12, 2, 3, 15],       // South Atlantic high
  [-32, 75, 2, 3, 16],        // Mascarene high (Indian Ocean)
];
function climAnalytic(m) {
  const P = new Float32Array(NX * NY), w = winter(m);
  const itcz = 4 - 6 * w;                                  // about 10 S in January .. 10 N in July
  for (let j = 0; j < NY; j++) {
    const la = latOf(j);
    let p = 1013;
    p -= 5 * g(la - itcz, 7);                               // the equator's low (rain belt)
    p += (5 - 1.5 * w) * g(la - (31 + 3 * -w), 9);          // northern subtropical high belt (further north in summer)
    p += (7 + 1.5 * w) * g(la - (-30 + 3 * -w), 9);         // southern
    p -= (6 + 5 * w) * g(la - 60, 9);                       // northern subpolar lows (deeper in winter)
    p -= (24 - 2 * w) * g(la + 64, 7);                      // the Southern Ocean trough
    p += 6 * g(la + 90, 10) + (3 + 3 * w) * g(la - 88, 10); // polar highs
    for (let i = 0; i < NX; i++) P[j * NX + i] = p;
  }
  for (const [cl, co, aJ, aL, r] of CENTRES) {
    const a = aL + (aJ - aL) * (w + 1) / 2;
    for (let j = 0; j < NY; j++) {
      const dl = latOf(j) - cl; if (Math.abs(dl) > 3 * r) continue;
      for (let i = 0; i < NX; i++) {
        const dx = wrapLon(lonOf(i) - co) * Math.cos(latOf(j) * Math.PI / 180);
        P[j * NX + i] += a * Math.exp(-(dl * dl + dx * dx) / (2 * r * r));
      }
    }
  }
  return P;
}
// ---------------------------------------------------------------- the climate warming with the simulated years
// The measured climate is 2022-2023's. The simulated world runs on (it was in the 2060s on Dec 14, 2026), so the sky's
// climate moves with its year, along the IPCC's middle path (SSP2-4.5): global warming over 1850-1900 of about
// 1.5 C in 2021-2040, 2.0 C in 2041-2060 and 2.7 C in 2081-2100 (AR6 WGI, Summary for Policymakers), taken at the
// middle of each period and joined by straight lines (about 1.3 C in 2022-2023). With each degree beyond 2022-2023:
//   - the mid-latitude storm tracks and the belts round them move poleward: 0.8 degrees of latitude in the south
//     (where the shift is robust), 0.45 in the north (where it is weaker and regional), most at 30-70 degrees;
//   - the southern westerlies strengthen by 0.5 m/s;
//   - tropical storms: about 7% fewer, 2.5% stronger on average, and more of them reach the strongest categories
//     (IPCC AR6 and the WMO's 2020 assessment, Knutson et al.: about -14% in number, +5% in intensity at 2 C).
// These per-degree figures are this model's simple reading of those assessments, not numbers they give per degree.
const WARMING = [[1950, 0.6], [2000, 0.9], [2023, 1.3], [2031, 1.5], [2051, 2.0], [2091, 2.7], [2200, 3.6]];
export function warmingAt(year) {
  for (let k = 1; k < WARMING.length; k++) if (year <= WARMING[k][0]) {
    const [y0, t0] = WARMING[k - 1], [y1, t1] = WARMING[k]; return t0 + (t1 - t0) * Math.max(0, year - y0) / (y1 - y0);
  }
  return WARMING[WARMING.length - 1][1];
}
let dT = 0;                                         // degrees of warming beyond the measured climate (2022-2023)
export function setYear(year) { dT = year ? Math.max(-0.5, warmingAt(year) - warmingAt(2022.5)) : 0; }
export const warmingNow = () => dT;
// how far poleward the belts and storm tracks sit at a latitude, degrees
export function shiftAt(lat) {
  const a = Math.abs(lat), w = a < 25 || a > 80 ? 0 : Math.sin(Math.PI * Math.min(1, (a - 25) / 50)) ** 0.7;
  return Math.sign(lat) * (lat < 0 ? 0.8 : 0.45) * dT * w;
}
// the climate's rows moved poleward: each latitude takes the pressure measured shiftAt() nearer the equator
function shifted(P) {
  if (Math.abs(dT) < 0.01) return P;
  const Q = new Float32Array(P.length);
  for (let j = 0; j < NY; j++) {
    const src = latOf(j) - shiftAt(latOf(j)), fy = clamp((src - LAT0) / DEG, 0, NY - 1), y0 = Math.floor(fy), y1 = Math.min(NY - 1, y0 + 1), t = fy - y0;
    for (let i = 0; i < NX; i++) Q[j * NX + i] = P[y0 * NX + i] * (1 - t) + P[y1 * NX + i] * t;
  }
  return Q;
}

// a measured climate (monthly mean sea-level pressure on this grid, 12 maps), when there is one
let CLIM = null;
export function useClimate(doc) {                     // { nx, ny, months: [12][nx*ny] } on this grid
  if (doc && doc.nx === NX && doc.ny === NY && doc.months && doc.months.length === 12) CLIM = doc.months.map((a) => Float32Array.from(a));
}
export function climate(m) {                          // m: month 0-11, fractional; the two nearest months blended
  return shifted(climateNow(m));
}
function climateNow(m) {
  if (!CLIM) return climAnalytic(m);
  const a = Math.floor(m - 0.5 + 12) % 12, b = (a + 1) % 12, f = ((m - 0.5 + 12) % 12) - Math.floor((m - 0.5 + 12) % 12);
  const P = new Float32Array(NX * NY);
  for (let k = 0; k < P.length; k++) P[k] = CLIM[a][k] * (1 - f) + CLIM[b][k] * f;
  return P;
}

// ---------------------------------------------------------------- winds from pressure
// u, v (m/s, east and north) about 3 km up, from sea-level pressure P (hPa)
export function windsFrom(P, m, out) {
  const U = out ? out.U : new Float32Array(NX * NY), V = out ? out.V : new Float32Array(NX * NY), w = winter(m);
  const itcz = 4 - 6 * w;
  for (let j = 0; j < NY; j++) {
    const la = latOf(j), phi = la * Math.PI / 180, c = Math.max(0.05, Math.cos(phi));
    const jn = Math.min(NY - 1, j + 1), js = Math.max(0, j - 1);
    const dy = (jn - js) * DEG * Math.PI / 180 * R * 1000, dx = 2 * DEG * Math.PI / 180 * R * 1000 * c;
    const fa = Math.max(Math.abs(Math.sin(phi)), Math.sin(10 * Math.PI / 180)) * 2 * OMEGA, sgn = la >= 0 ? 1 : -1;
    const f = fa * sgn;
    // turned toward the low: anticlockwise in the north, clockwise in the south
    const th = 12 * Math.PI / 180 * sgn, ct = Math.cos(th), st = Math.sin(th);
    // the westerlies strengthen with height (stronger in each hemisphere's winter)
    const shear = (7 + 3 * w * sgn) * g(Math.abs(la) - 42, 13) + (la < 0 ? 0.5 * dT * g(la + 52 + 0.8 * dT, 10) : 0);
    const bal = clamp((Math.abs(la) - 6) / 10, 0, 1);         // how well the pressure balance holds
    const trade = -7 * g(la - itcz, 14), toward = -2.5 * Math.tanh((la - itcz) / 6);
    for (let i = 0; i < NX; i++) {
      const k = j * NX + i, ie = (i + 1) % NX, iw = (i + NX - 1) % NX;
      const dpdx = (P[j * NX + ie] - P[j * NX + iw]) * 100 / dx, dpdy = (P[jn * NX + i] - P[js * NX + i]) * 100 / dy;
      let u = -dpdy / (RHO * f) * 1.25, v = dpdx / (RHO * f) * 1.25;
      const uu = u * ct - v * st, vv = u * st + v * ct;
      u = (uu + shear) * bal + trade * (1 - bal); v = vv * bal + toward * (1 - bal) + vv * 0.35 * (1 - bal);
      const s = Math.hypot(u, v); if (s > 44) { u *= 44 / s; v *= 44 / s; }
      U[k] = u; V[k] = v;
    }
  }
  return { U, V };
}

// ---------------------------------------------------------------- the weather's lows and highs
// kinds: "low" (mid-latitude storm), "high" (travelling high), "tc" (tropical storm)
// where storms are born: lat, lon, spread (deg), births per day in January, in July
const LOW_BIRTH = [
  [37, -72, 5, 0.45, 0.2],     // off the US east coast
  [42, -102, 5, 0.35, 0.2],    // east of the Rockies
  [36, 140, 6, 0.5, 0.2],      // off Japan / East China Sea
  [52, -160, 8, 0.25, 0.15],   // North Pacific
  [55, -40, 8, 0.25, 0.15],    // North Atlantic (secondary storms)
  [43, 9, 3, 0.2, 0.03],       // the Mediterranean (Genoa), winter
  [47, 100, 6, 0.15, 0.25],    // Mongolia
  [62, 60, 10, 0.15, 0.2],     // northern Russia
  [-45, -60, 6, 0.35, 0.4],    // east of the Andes / Patagonia
  [-42, 155, 6, 0.3, 0.35],    // Tasman Sea
  [-42, 20, 8, 0.3, 0.35],     // south of Africa
  [-48, 80, 12, 0.35, 0.45],   // southern Indian Ocean
  [-50, -140, 14, 0.35, 0.45], // South Pacific
  [-48, -20, 12, 0.3, 0.4],    // South Atlantic
];
// besides those, storms born anywhere round each latitude band (10 degrees wide): births per day in January, in
// July, and how deep they get (1 = an ordinary storm). Each band's numbers were fitted so that the simulated day-to-day
// pressure swings at that latitude match the real ones (ERA5 2022-2023, sky_climate.json), January and July.
// The near-equator bands are the weak tropical waves that drift west.
export const BAND_BIRTH = [
  [-85, 0.11, 0.19, 1],
  [-75, 0.33, 0.68, 1],
  [-65, 0.58, 1.45, 1],
  [-55, 0.81, 2.33, 1],
  [-45, 0.3, 1.12, 1],
  [-35, 0.11, 1.24, 1],
  [-25, 0.08, 0.81, 0.4],
  [-15, 0.57, 1.4, 0.15],
  [-5, 3.37, 3.26, 0.1],
  [5, 2.29, 3.68, 0.1],
  [15, 0.14, 0.15, 0.15],
  [25, 0.18, 0.03, 0.4],
  [35, 0.46, 0.04, 1],
  [45, 0.73, 0.01, 1],
  [55, 1.46, 0.16, 1],
  [65, 0.92, 0.26, 1],
  [75, 0.41, 0.27, 1],
  [85, 0.58, 0.22, 1],
];
// tropical storm basins: lat range, lon range, storms a year, peak month (0-11), season spread (months)
const TC_BASINS = [
  [10, 20, -65, -20, 14, 8.3, 1.4],     // North Atlantic (and the Caribbean)
  [10, 17, -115, -95, 16, 7.5, 1.5],    // eastern North Pacific
  [8, 20, 125, 165, 26, 8, 2.2],        // western North Pacific
  [10, 18, 62, 92, 5, 9.8, 2.4],        // north Indian Ocean (May and Oct-Nov)
  [-17, -8, 50, 110, 15, 1.6, 1.6],     // south Indian Ocean
  [-18, -10, 140, 190, 11, 1.6, 1.5],   // Australia and the South Pacific
];
const TC_YEAR = 87;
// the storms' numbers, set against real day-to-day pressure swings (sky_climate.json's sd): births, depth, size, life
export const TUNE = { lowRate: 1, lowDepth: 1, lowSize: 1, lowLife: 1, highRate: 1, highDepth: 1, highSize: 1 };
const HIGH_RATE = 0.55;                   // travelling highs per storm

let landGrid = null;                      // 0-1, how much of each cell is land
// the ocean's warmth (ocean.js): { anomaly(k): sea surface degrees above usual at grid cell k, at(lat, lon), enso }
let OCEAN = null;
export function setOcean(o) { OCEAN = o; }
// atlEnso, epacEnso: El Nino's pull on each basin's storm count, per degree of the index (calibrated Dec 20, 2026 on
// real seasons: the US saw 37 landfalling named storms in the 15 strongest El Nino years since 1950 against 61 in the
// 15 coldest La Nina years, about x0.61 across 3 degrees, so -0.165; eastern Pacific seasons averaged 15.4 named
// storms in El Nino years and 13.1 in La Nina years (NOAA CPC, 1981-2010), about +8% a degree, of which the warmer
// water itself (ocean.js) already gives about +4%, so +0.045). born, deeper, lift, lowBorn, lowDeeper: rules of
// thumb, not fitted (warm water feeds storms through evaporation)
const OCEAN_FX = { born: Math.log(1.5), deeper: 0.08, lift: 0.12, atlEnso: -0.165, epacEnso: 0.045, lowBorn: 0.25, lowDeeper: 0.05 };
export function setLand(L) { landGrid = L; }
const landAt = (la, lo) => {
  if (!landGrid) return 0;
  const j = clamp(Math.round((la - LAT0) / DEG), 0, NY - 1), i = ((Math.round((lo + 180) / DEG) % NX) + NX) % NX;
  return landGrid[j * NX + i];
};
const seasonal = (m, jan, jul) => jul + (jan - jul) * (winter(m) + 1) / 2;
const rnd = (a, b) => a + Math.random() * (b - a);
const gauss = () => { let s = 0; for (let k = 0; k < 6; k++) s += Math.random(); return (s - 3) / Math.sqrt(0.5); };

function newLow(la, lo) {
  const life = rnd(70, 140) * TUNE.lowLife, peak = -rnd(10, 32) * (Math.abs(la) > 40 ? 1.15 : 1) * TUNE.lowDepth;
  return { kind: "low", lat: la, lon: lo, age: 0, life, peak, r: rnd(650, 1150) * TUNE.lowSize, depth: 0 };
}
function newHigh(la, lo) { return { kind: "high", lat: la, lon: lo, age: 0, life: rnd(90, 190), peak: rnd(6, 16) * TUNE.highDepth, r: rnd(1200, 1900) * TUNE.highSize, depth: 0 }; }
function newTC(la, lo) { return { kind: "tc", lat: la, lon: lo, age: 0, life: rnd(110, 260), peak: -rnd(12, 70), r: rnd(220, 380), depth: 0, sea: 1 }; }

// how deep a system is at its age: builds over the first part of its life, then fills
function shape(s) {
  const x = s.age / s.life, up = s.kind === "tc" ? 0.55 : 0.35;
  return x < up ? Math.sin(x / up * Math.PI / 2) : Math.max(0, Math.cos((x - up) / (1 - up) * Math.PI / 2));
}

export class Sky {
  constructor(month) {
    this.m = month; this.systems = []; this.t = 0;
    this.climP = climate(month); this.climW = windsFrom(this.climP, month);
    this.P = new Float32Array(NX * NY); this.W = { U: new Float32Array(NX * NY), V: new Float32Array(NX * NY) };
    this.Wc = { U: new Float32Array(NX * NY), V: new Float32Array(NX * NY) };   // the winds that carry the clouds
    this.lift = new Float32Array(NX * NY); this.births = { low: 0, high: 0, tc: 0 };
    this.compose();
  }
  setYear(y) {                          // the simulated year: the climate moves with it (re-read when the warming changes)
    const before = dT; setYear(y);
    if (Math.abs(dT - before) > 0.02) { this.climP = climate(this.m); this.climW = windsFrom(this.climP, this.m); }
  }
  setMonth(m) { if (Math.abs(((m - this.m + 18) % 12) - 6) > 0.02) { this.m = m; this.climP = climate(m); this.climW = windsFrom(this.climP, m); } }
  // start from a real pressure map (hPa on this grid, in the real month mReal): its lows and highs become systems
  seed(Preal, mReal) {
    const C = climate(mReal), A = new Float32Array(NX * NY);
    for (let k = 0; k < A.length; k++) A[k] = Preal[k] - C[k];
    this.systems = [];
    for (let j = 2; j < NY - 2; j++) for (let i = 0; i < NX; i++) {
      const a = A[j * NX + i]; if (Math.abs(a) < 6) continue;
      let ext = true;
      for (let dj = -2; dj <= 2 && ext; dj++) for (let di = -2; di <= 2; di++) {
        if (!dj && !di) continue;
        const b = A[(j + dj) * NX + (i + di + NX) % NX];
        if (a < 0 ? b < a : b > a) { ext = false; break; }
      }
      if (!ext) continue;
      // size from the curvature at the centre (for a bell shape: depth / curvature)
      const la = latOf(j), c = Math.cos(la * Math.PI / 180), dk = DEG * 111;
      const lap = (A[j * NX + (i + 1) % NX] + A[j * NX + (i + NX - 1) % NX] - 2 * a) / ((dk * c) ** 2) + (A[(j + 1) * NX + i] + A[(j - 1) * NX + i] - 2 * a) / (dk * dk);
      const r = clamp(Math.sqrt(Math.abs(4 * a / (lap || 1e-9))), 300, 2000);
      const s = a < 0 ? (Math.abs(la) < 25 && a < -10 && r < 600 ? newTC(la, lonOf(i)) : newLow(la, lonOf(i))) : newHigh(la, lonOf(i));
      s.r = s.kind === "tc" ? Math.min(r, 450) : r; s.peak = a / 0.85; s.age = s.life * (s.kind === "tc" ? 0.55 : 0.35);   // at its peak now
      this.systems.push(s);
    }
    this.compose();
    return this.systems.length;
  }
  // a few days run at once, to fill an empty sky with weather (when no real pressure map is at hand)
  spinUp(hours) { for (let h = 0; h < hours; h += 3) this.step(3, true); this.compose(); }

  step(h, quiet) {                       // h hours of weather
    const m = this.m, sum = { low: 0, high: 0, tc: 0 };
    // births
    for (const [la, lo, sp, jan, jul] of LOW_BIRTH) {
      const rate = (la > 0 ? seasonal(m, jan, jul) : seasonal(m, jul, jan)) / 24 * h * TUNE.lowRate;
      // storms that grow over the sea (off the US east coast, off Japan, the Southern Ocean...) are likelier and
      // deeper where the water is warmer than usual (ocean.js): warm currents feed them
      const bla = clamp(la + shiftAt(la) + gauss() * sp * 0.5, -75, 75), blo = wrapLon(lo + gauss() * sp);
      const wsea = OCEAN ? OCEAN.at(bla, blo) : 0;
      if (Math.random() < rate * Math.exp(OCEAN_FX.lowBorn * wsea)) {
        const low = newLow(bla, blo); low.peak *= clamp(1 + OCEAN_FX.lowDeeper * wsea, 0.8, 1.2);
        this.systems.push(low); sum.low++;
        if (Math.random() < HIGH_RATE * TUNE.highRate) { this.systems.push(newHigh(clamp(la - Math.sign(la) * rnd(4, 10), -70, 70), wrapLon(lo - rnd(15, 30)))); sum.high++; }
      }
    }
    for (const b of BAND_BIRTH) {
      const [la, jan, jul, deep] = b, rate = seasonal(m, jan, jul) / 24 * h * TUNE.lowRate;
      let k = Math.floor(rate) + (Math.random() < rate % 1 ? 1 : 0);
      while (k-- > 0) {
        const lat0 = la + rnd(-5, 5), lat = clamp(lat0 + shiftAt(lat0), -86, 86), lon = rnd(-180, 180);
        const s = newLow(lat, lon); s.peak *= deep; if (deep < 0.5) { s.r *= 1.2; s.wave = 1; }
        this.systems.push(s); sum.low++;
        if (deep >= 0.5 && Math.random() < HIGH_RATE * TUNE.highRate) { this.systems.push(newHigh(clamp(lat + rnd(-6, 6), -86, 86), wrapLon(lon - rnd(15, 30)))); sum.high++; }
      }
    }
    TC_BASINS.forEach(([la0, la1, lo0, lo1, n, peak, spread], b) => {
      const d = ((m - peak + 18) % 12) - 6;
      const norm = 1 / (spread * Math.sqrt(2 * Math.PI));
      const perHour = n * norm * Math.exp(-(d * d) / (2 * spread * spread)) / (365.25 / 12 * 24);
      // the ocean (ocean.js): a spot picked first, then storms likelier where the water is warmer than usual, and
      // El Nino's pull on the Atlantic (fewer) and the eastern Pacific (more)
      const la = rnd(la0, la1), lo = wrapLon(rnd(lo0, lo1));
      const sst = OCEAN ? OCEAN.at(la, lo) : 0, en = OCEAN ? OCEAN.enso : 0;
      const ofx = Math.exp(OCEAN_FX.born * sst + (b === 0 ? OCEAN_FX.atlEnso * en : b === 1 ? OCEAN_FX.epacEnso * en : 0));
      if (Math.random() < perHour * h * Math.max(0.3, 1 - 0.07 * dT) * ofx) {
        const s = newTC(la, lo);
        s.peak *= 1 + 0.025 * dT;
        if (Math.random() < 0.065 * dT) s.peak = -rnd(45, 75);          // more reach the strongest categories
        this.systems.push(s); sum.tc++;
      }
    });
    for (const k in sum) this.births[k] += sum[k];
    // movement and life
    const keep = [];
    for (const s of this.systems) {
      s.age += h;
      if (s.age >= s.life) continue;
      const j = clamp(Math.round((s.lat - LAT0) / DEG), 0, NY - 1), i = ((Math.round((s.lon + 180) / DEG) % NX) + NX) % NX;
      let u = this.climW.U[j * NX + i], v = this.climW.V[j * NX + i];
      const ns = s.lat >= 0 ? 1 : -1;
      if (s.kind === "low" && s.wave) { u = u * 0.9; v = 0; }
      else if (s.kind === "low") { u = u * 1.15 + 4; v = v * 0.6 + 2.2 * ns; }
      else if (s.kind === "high") { u = u * 0.8 + 2; v = v * 0.5 - 1 * ns; }
      else {
        // tropical: the trades carry it west; it drifts poleward (and a little west), then the westerlies take it
        u = u * 0.9 - 1.5; v = v * 0.5 + 2.2 * ns;
        const land = landAt(s.lat, s.lon);
        s.sea = Math.max(0, s.sea - h * land / 18);           // weakens within a day or two over land
        if (Math.abs(s.lat) > 34 || s.sea < 0.15) {           // becomes an ordinary storm, wider and shallower
          s.kind = "low"; s.r = Math.max(s.r * 2.2, 700); s.peak *= 0.55 * Math.max(0.3, s.sea); s.life = s.age + rnd(40, 90);
        }
      }
      const km = 3.6 * h;
      s.lat = clamp(s.lat + v * km / 111, -82, 82);
      s.lon = wrapLon(s.lon + u * km / (111 * Math.max(0.1, Math.cos(s.lat * Math.PI / 180))));
      // a tropical storm deepens over water warmer than usual and weakens over cooler (its own cold wake too)
      const warm = s.kind === "tc" && OCEAN ? clamp(1 + OCEAN_FX.deeper * OCEAN.at(s.lat, s.lon), 0.6, 1.4) : 1;
      s.depth = s.peak * shape(s) * (s.kind === "tc" ? s.sea * warm : 1);
      keep.push(s);
    }
    this.systems = keep;
    this.t += h;
    if (!quiet) this.compose();
  }

  // the pressure map, the winds and where air rises
  compose() {
    const P = this.P, A = new Float32Array(NX * NY);
    for (const s of this.systems) {
      const d = s.depth || s.peak * shape(s); if (Math.abs(d) < 0.3) continue;
      const rd = s.r / 111, j0 = clamp(Math.floor((s.lat - 3 * rd - LAT0) / DEG), 0, NY - 1), j1 = clamp(Math.ceil((s.lat + 3 * rd - LAT0) / DEG), 0, NY - 1);
      for (let j = j0; j <= j1; j++) {
        const la = latOf(j), c = Math.max(0.05, Math.cos(la * Math.PI / 180)), dl = (la - s.lat) * 111;
        const span = Math.min(180, 3 * rd / c), i0 = Math.floor((s.lon - span + 180) / DEG), i1 = Math.ceil((s.lon + span + 180) / DEG);
        for (let ii = i0; ii <= i1; ii++) {
          const i = ((ii % NX) + NX) % NX, dx = wrapLon(lonOf(i) - s.lon) * 111 * c;
          A[j * NX + i] += d * Math.exp(-(dl * dl + dx * dx) / (s.r * s.r));
        }
      }
    }
    for (let k = 0; k < P.length; k++) P[k] = this.climP[k] + A[k];
    windsFrom(P, this.m, this.W);
    // the clouds ride mostly on the big flow: 40% of each storm's own swirl (a storm's cloud shield turns far less
    // than the air does, because the cloud keeps forming and raining out; carried on the full swirl, every storm's
    // cloud wound itself into a tight little spiral within a day)
    for (let k = 0; k < P.length; k++) {
      this.Wc.U[k] = this.climW.U[k] + 0.4 * (this.W.U[k] - this.climW.U[k]);
      this.Wc.V[k] = this.climW.V[k] + 0.4 * (this.W.V[k] - this.climW.V[k]);
    }
    // rising air: the curvature of the pressure (lows), the climate's rain belts, and poleward flow in mid-latitudes
    const L = this.lift, C = this.climP, U = this.W.U, V = this.W.V;
    for (let j = 1; j < NY - 1; j++) {
      const la = latOf(j), c = Math.max(0.1, Math.cos(la * Math.PI / 180)), dk = DEG * 111 / 100;   // in 100 km
      const mid = g(Math.abs(la) - 45, 15), ns = la >= 0 ? 1 : -1;
      for (let i = 0; i < NX; i++) {
        const k = j * NX + i, e = j * NX + (i + 1) % NX, w = j * NX + (i + NX - 1) % NX, n = k + NX, s = k - NX;
        const lapA = (A[e] + A[w] - 2 * A[k]) / ((dk * c) ** 2) + (A[n] + A[s] - 2 * A[k]) / (dk * dk);
        const lapC = (C[e] + C[w] - 2 * C[k]) / ((dk * c) ** 2) + (C[n] + C[s] - 2 * C[k]) / (dk * dk);
        // a storm's whole area rises (its cloud shield is as big as the low), most of all at its centre; highs sink
        const x = 0.7 * lapA - A[k] / 9 + 2.6 * lapC + 0.08 * V[k] * ns * mid + 0.02 * (C[k] < 1009 ? 1009 - C[k] : -(C[k] - 1016) * 0.5) * (1 - mid);
        // warmer tropical seas than usual lift more air (more cloud and rain), cooler ones less (ocean.js)
        const sea = OCEAN ? OCEAN_FX.lift * OCEAN.anomaly(k) * (1 - clamp((Math.abs(la) - 20) / 15, 0, 1)) : 0;
        L[k] = Math.tanh(x + sea);
      }
    }
    for (let i = 0; i < NX; i++) { L[i] = L[NX + i]; L[(NY - 1) * NX + i] = L[(NY - 2) * NX + i]; }
  }
  // for checking
  stats() {
    const n = { low: 0, high: 0, tc: 0 }; let deep = 0;
    for (const s of this.systems) { n[s.kind]++; if (s.depth < deep) deep = s.depth; }
    let pmin = 1e9, pmax = 0; for (const p of this.P) { pmin = Math.min(pmin, p); pmax = Math.max(pmax, p); }
    return { month: this.m, warming: +dT.toFixed(2), hours: this.t, now: n, born: this.births, deepest: Math.round(deep), pmin: Math.round(pmin), pmax: Math.round(pmax) };
  }
}
