// Clouds (off until you tick "Real clouds"): the simulated world's own weather, started from the real sky.
// (Dec 14, 2026. Earlier the same day it played the last hours of real satellite pictures as a loop; before that a
// first version let one real picture drift on made-up winds and grew soft blobs, which looked fake and turned the
// Arctic into one big ring.)
//
// How it works:
//  1. The start: the newest real satellite picture of the world's clouds (the satellites below), and today's real
//     sea-level pressure map (from Open-Meteo, via the coordinator).
//  2. The weather then runs on its own at the simulation's pace (about 2.4 hours of weather a second, a month every
//     5 minutes, its seasons following the simulated month): lows and highs that are born, drift, deepen and fade,
//     tropical storms in their seasons, and the winds that blow round them (skysim.js).
//  3. The clouds are carried by those winds on the graphics card, build where the air rises (in lows, ahead of them
//     and in the equator's rain belt) and clear where it sinks (in highs). New cloud takes its texture from real
//     satellite cloud, not from drawn noise.
//
// The satellites for the starting picture, each over its own part of the world, blended where they overlap:
//   GOES-West and GOES-East (NOAA, via NASA GIBS): GeoColor, the Americas and the eastern Pacific
//   Meteosat MTG at 0 deg (EUMETSAT): GeoColour plus its infrared, Europe, Africa and the Atlantic
//   Meteosat at 45.5 deg (EUMETSAT, the Indian Ocean service): infrared, kept only where EUMETSAT's own cloud mask
//     says cloud (so cold ground and snow aren't drawn as cloud)
//   Himawari (Japan, via NASA GIBS): infrared, East Asia, Australia and the western Pacific
//   VIIRS (NOAA-20, via NASA GIBS): yesterday's polar picture, for the poles, which the others can't see
import * as THREE from "/vendor/three.min.js";
import { SUN, NIGHT_GLSL } from "/sun.js";
import { Sky, NX, NY, LAT0, DEG, useClimate, setLand, setYear } from "/skysim.js";
import { stepOcean } from "/ocean.js";

const GIBS = (layer, fmt) => (t, b, w, h) => "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0" +
  `&LAYERS=${layer}&STYLES=&CRS=EPSG:4326&BBOX=${b}&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/${fmt}${t ? "&TIME=" + t : ""}`;
const EUM = (layer, fmt) => (t, b, w, h) => "https://view.eumetsat.int/geoserver/wms?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0" +
  `&LAYERS=${layer}&STYLES=&CRS=EPSG:4326&BBOX=${b}&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/${fmt}${t ? "&TIME=" + t : ""}`;
const SATS = [
  { name: "GOES-West", lon: -137.2, kind: "color", url: GIBS("GOES-West_ABI_GeoColor", "jpeg") },
  { name: "GOES-East", lon: -75.2, kind: "color", url: GIBS("GOES-East_ABI_GeoColor", "jpeg") },
  { name: "Meteosat (0\u00b0)", lon: 0, kind: "color", url: EUM("mtg_fd:rgb_geocolour", "jpeg"), ir: EUM("mtg_fd:ir105_hrfi", "png"), irGrey: true },
  { name: "Meteosat (Indian Ocean)", lon: 45.5, kind: "masked", url: EUM("msg_iodc:ir108", "png"), mask: EUM("msg_iodc:clm", "png") },
  { name: "Himawari", lon: 140.7, kind: "ir", url: GIBS("Himawari_AHI_Band13_Clean_Infrared", "png") },
];
const POLAR = ["VIIRS_NOAA20_Brightness_Temp_BandI5_Night", "VIIRS_NOAA20_Brightness_Temp_BandI5_Day"];
// per graphics quality: the cloud map's width (height is half)
const DETAIL = { cheap: 1024, low: 1024, medium: 2048, high: 2048, epic: 4096 };
const SIM_HOURS_PER_SEC = 720 / 300;                     // the world's pace: a month (720 hours) every 5 minutes
const PERIOD = 30;                                       // hours a texture layer is carried before it starts afresh
const STEP_SECS = 0.5;                                   // the weather moves on in steps this far apart; the picture glides between
const MAXW = 45;                                         // m/s the wind texture can hold

// ---------------------------------------------------------------- reading the pictures
// a picture or file that hasn't come in time counts as missing (a satellite server that never answers used to stall
// the whole sky, so on some visits no clouds ever appeared)
const inTime = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error("timed out")), ms))]);
const load = (src) => { const i = new Image(); i.crossOrigin = "anonymous"; i.src = src; return inTime(i.decode().then(() => i), 25000).catch((e) => { i.src = ""; throw e; }); };
const getJSON = (url) => inTime(fetch(url).then((r) => r.json()), 15000);
function pixelsOf(img, w, h) {
  const c = document.createElement("canvas"); c.width = w; c.height = h;
  const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0, w, h);
  return x.getImageData(0, 0, w, h).data;
}
// how cloudy a pixel is, 0-1, or -1 for no picture there
// GeoColor: cloud is white to pale grey (low cloud at night a pale blue); ground and sea are coloured or dark, and
// city lights are saturated orange
function colorCloud(p, k) {
  const r = p[k], g = p[k + 1], b = p[k + 2], hi = Math.max(r, g, b), lo = Math.min(r, g, b);
  if (hi < 6) return 0;                                   // black: night sea (the edge of the disk is cut by the view weight)
  const sat = (hi - lo) / hi;
  return Math.max(0, Math.min(1, (lo / 255 - 0.3) / 0.42)) * (1 - 0.75 * Math.max(0, Math.min(1, (sat - 0.16) / 0.3)));
}
// infrared: a grey ramp toward the coldest (whitest) tops, then colours for the tallest storms
function irCloud(p, k) {
  if (p[k + 3] < 128) return -1;
  const r = p[k], g = p[k + 1], b = p[k + 2], hi = Math.max(r, g, b), lo = Math.min(r, g, b);
  if (hi - lo > 46) return b >= r && b >= g ? 0.75 : 1;
  return Math.max(0, Math.min(1, (lo - 140) / 80));
}
// EUMETSAT's infrared (white = cold) and cloud mask (white = cloud, green = clear land, blue = clear sea)
const greyCloud = (p, k) => (p[k + 3] < 128 ? -1 : Math.max(0, Math.min(1, ((p[k] + p[k + 1] + p[k + 2]) / 765 - 0.35) / 0.45)));
const maskCloud = (p, k) => (p[k + 3] < 128 ? -1 : Math.min(p[k], p[k + 1], p[k + 2]) / 255);
function polarCloud(p, k) {
  if (p[k + 3] < 128 || p[k] + p[k + 1] + p[k + 2] < 12) return -1;
  const lum = (0.3 * p[k] + 0.59 * p[k + 1] + 0.11 * p[k + 2]) / 255;
  return Math.max(0, Math.min(1, (0.72 - lum) / 0.4));
}

// each satellite's part of the map (160 deg of longitude round it, 76 deg north and south), split at the dateline
function pieces(s, GW) {
  const ppd = GW / 360, lo0 = s.lon - 80, lo1 = s.lon + 80;
  const spans = lo0 < -180 ? [[lo0 + 360, 180], [-180, lo1]] : lo1 > 180 ? [[lo0, 180], [-180, lo1 - 360]] : [[lo0, lo1]];
  return spans.map(([a, b]) => {
    const w = Math.round((b - a) * ppd), h = Math.round(152 * ppd), x0 = Math.round((a + 180) * ppd), y0 = Math.round(14 * ppd);
    // how squarely the satellite sees each pixel: full near the middle, fading out toward the edge of its view
    const wt = new Float32Array(w * h);
    for (let j = 0; j < h; j++) {
      const cl = Math.cos((76 - (j + 0.5) / ppd) * Math.PI / 180);
      for (let i = 0; i < w; i++) {
        const ang = Math.acos(cl * Math.cos(((a + (i + 0.5) / ppd) - s.lon) * Math.PI / 180)) * 180 / Math.PI;
        wt[j * w + i] = Math.max(0, Math.min(1, (72 - ang) / 17));
      }
    }
    return { bbox: `-76,${a},76,${b}`, w, h, x0, y0, wt };
  });
}

const stamp = (d) => d.toISOString().replace(".000", "");
const hourAgo = (n) => { const d = new Date(Date.now() - n * 3600e3); d.setUTCMinutes(0, 0, 0); return d; };

// one hour's picture of the whole world's clouds, 0-255, rows from the south (as the graphics card wants them)
async function frame(time, GW, geo, polar, lastGood) {
  const GH = GW / 2, sum = new Float32Array(GW * GH), wsum = new Float32Array(GW * GH);
  const got = await Promise.all(SATS.map((s, si) => Promise.all(geo[si].map(async (P) => {
    const [img, msk, ir] = await Promise.all([load(s.url(stamp(time), P.bbox, P.w, P.h)), s.mask ? load(s.mask(stamp(time), P.bbox, P.w, P.h)) : null,
      s.ir ? load(s.ir(stamp(time), P.bbox, P.w, P.h)).catch(() => null) : null]);
    return { P, px: pixelsOf(img, P.w, P.h), mk: msk && pixelsOf(msk, P.w, P.h), ix: ir && pixelsOf(ir, P.w, P.h), irGrey: !!s.irGrey };
  })).catch(() => null)));
  let missing = 0;
  got.forEach((parts, si) => {
    const s = SATS[si];
    if (!parts) { missing++; parts = lastGood[si]; }                    // a satellite that didn't answer for this hour keeps its last picture
    else lastGood[si] = parts;
    if (!parts) return;
    for (const { P, px, mk, ix, irGrey } of parts) {
      for (let j = 0; j < P.h; j++) {
        const row = (GH - 1 - (P.y0 + j)) * GW, lat = 76 - (j + 0.5) * 152 / P.h;
        for (let i = 0; i < P.w; i++) {
          const w = P.wt[j * P.w + i]; if (w <= 0) continue;
          const k = (j * P.w + i) * 4;
          let v = s.kind === "color" ? colorCloud(px, k) : s.kind === "ir" ? irCloud(px, k) : greyCloud(px, k);
          if (v < 0) continue;
          if (mk) { const m = maskCloud(mk, k); if (m < 0) continue; v = m * (0.45 + 0.55 * v); }
          // the colour pictures go dim at dusk: cold, high cloud from the infrared still counts (not toward the poles,
          // where frozen ground at night is as cold as cloud)
          if (ix && Math.abs(lat) < 55) {
            if (irGrey) { if (ix[k + 3] >= 128) v = Math.max(v, Math.max(0, Math.min(1, (ix[k] - 120) / 60))); }
            else { const c = irCloud(ix, k); if (c > 0.55) v = Math.max(v, Math.min(1, (c - 0.55) / 0.3)); }
          }
          const n = row + (P.x0 + i) % GW;
          sum[n] += v * w; wsum[n] += w;
        }
      }
    }
  });
  const out = new Uint8Array(GW * GH), PW = 1024, scale = PW / GW;
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) {
    const n = y * GW + x, ws = Math.min(1, wsum[n]);
    const pv = polar ? Math.max(0, polar[(511 - Math.floor(y * scale)) * PW + Math.floor(x * scale)]) : 0;   // polar picture rows run north-first
    const v = ws > 0 ? (sum[n] / wsum[n]) * ws + pv * (1 - ws) : pv;
    out[n] = Math.round(Math.max(0, Math.min(1, v)) * 255);
  }
  out.missing = missing;
  return out;
}

async function polarPicture() {                          // yesterday's VIIRS, 1024 x 512, north-first; -1 where it has nothing
  const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const pics = await Promise.all(POLAR.map((l) => load(GIBS(l, "png")(day, "-90,-180,90,180", 1024, 512)).then((i) => pixelsOf(i, 1024, 512)).catch(() => null)));
  const still = new Float32Array(1024 * 512).fill(-1);
  for (const p of pics) if (p) for (let i = 0; i < still.length; i++) if (still[i] < 0) still[i] = polarCloud(p, i * 4);
  return still;
}

// ---------------------------------------------------------------- the winds and rising air, as textures
// one texel per grid point (longitude -180 + 2.5 i, latitude LAT0 + 2.5 j): wind u, v in red and green, rising air in blue
function skyTexture() {
  const t = new THREE.DataTexture(new Uint8Array(NX * NY * 4), NX, NY, THREE.RGBAFormat);
  t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}
function fillSky(t, sky) {
  const d = t.image.data, { U, V } = sky.Wc, L = sky.lift;
  for (let k = 0; k < NX * NY; k++) {
    d[4 * k] = Math.round((Math.max(-MAXW, Math.min(MAXW, U[k])) / MAXW * 0.5 + 0.5) * 255);
    d[4 * k + 1] = Math.round((Math.max(-MAXW, Math.min(MAXW, V[k])) / MAXW * 0.5 + 0.5) * 255);
    d[4 * k + 2] = Math.round((L[k] * 0.5 + 0.5) * 255); d[4 * k + 3] = 255;
  }
  t.needsUpdate = true;
}
const LAT1 = LAT0 + DEG * (NY - 1);
const FLOW = `
uniform sampler2D wind;
vec2 gridUv(vec2 uv){                                   // the map's uv -> the sky grid texture's
  float lat = (uv.y - 0.5) * 180.0;
  float ty = (clamp(lat, ${LAT0.toFixed(2)}, ${LAT1.toFixed(2)}) - ${LAT0.toFixed(2)}) / ${(LAT1 - LAT0).toFixed(2)} * ${((NY - 1) / NY).toFixed(6)} + ${(0.5 / NY).toFixed(6)};
  return vec2(uv.x + ${(0.5 / NX).toFixed(6)}, ty);
}
vec2 windAt(vec2 uv){                                   // m/s east and north
  vec2 w = (texture2D(wind, gridUv(uv)).rg * 2.0 - 1.0) * ${MAXW.toFixed(1)};
  return w * smoothstep(89.0, 80.0, abs((uv.y - 0.5) * 180.0));
}
float liftAt(vec2 uv){ return texture2D(wind, gridUv(uv)).b * 2.0 - 1.0; }
vec2 back(vec2 uv, float secs){                         // where the air at uv was 'secs' seconds ago (negative: will be)
  float dt = secs / 3.0;
  for (int k = 0; k < 3; k++){
    vec2 w = windAt(uv); float c = max(0.15, cos((uv.y - 0.5) * 3.14159));
    uv -= vec2(w.x * dt / (111320.0 * c) / 360.0, w.y * dt / 110540.0 / 180.0);
  }
  return vec2(fract(uv.x), clamp(uv.y, 0.0, 1.0));
}
`;

// ---------------------------------------------------------------- the clouds' own weather, on the graphics card
// one step: the clouds carried on the winds (MacCormack's method, which keeps them sharp where plain resampling would
// blur them a little every step), then built up where the air rises and thinned where it sinks
const QUAD_V = "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }";
const ADVECT_F = `uniform sampler2D src; uniform float dt; varying vec2 vUv;` + FLOW + `
void main(){ gl_FragColor = vec4(texture2D(src, back(vUv, dt)).r, 0.0, 0.0, 1.0); }`;
// where the new cloud's texture comes from: two layers of map coordinates carried on the same winds as the clouds
// (texture advection), so the borrowed real cloud moves with the air instead of sliding under it and leaving trails;
// each layer starts afresh every PERIOD hours, half a period apart, fading in and out so no layer stretches too far
const COORDS_F = `uniform sampler2D src; uniform float dt; uniform vec2 fresh; varying vec2 vUv;` + FLOW + `
void main(){
  vec2 xb = back(vUv, dt); vec4 o = texture2D(src, xb);
  vec2 d = xb - vUv; d.x -= floor(d.x + 0.5);
  o += vec4(d, d);
  gl_FragColor = vec4(fresh.x > 0.5 ? vec2(0.0) : o.xy, fresh.y > 0.5 ? vec2(0.0) : o.zw);
}`;
const STEP_F = `uniform sampler2D C; uniform sampler2D H; uniform sampler2D detail; uniform sampler2D coords; uniform float dt; uniform float hours;
uniform vec2 res; uniform vec4 off; uniform vec2 wts; uniform vec4 rate; varying vec2 vUv;` + FLOW + `
void main(){
  vec2 p = back(vUv, dt);
  float hat = texture2D(H, vUv).r, bar = texture2D(H, back(vUv, -dt)).r, c0 = texture2D(C, vUv).r;
  float c = hat + 0.5 * (c0 - bar);
  // no new highs or lows from the correction: kept within the four map points it came from
  vec2 b = (floor(p * res - 0.5) + 0.5) / res, ts = 1.0 / res;
  float a1 = texture2D(C, b).r, a2 = texture2D(C, b + vec2(ts.x, 0.0)).r, a3 = texture2D(C, b + vec2(0.0, ts.y)).r, a4 = texture2D(C, b + ts).r;
  c = clamp(c, min(min(a1, a2), min(a3, a4)), max(max(a1, a2), max(a3, a4)));
  // where the cloud is heading: real satellite cloud from the same latitude somewhere else round the world (so
  // tropical towers stay tropical, storm bands stay in the mid-latitudes, and each latitude keeps its real amount
  // of cloud), made thicker where the air rises (lows, fronts, the rain belt) and thinner where it sinks (highs)
  float l = liftAt(vUv), up = max(l, 0.0), dn = max(-l, 0.0);
  vec4 o = texture2D(coords, vUv);
  float d = wts.x * texture2D(detail, vUv + o.xy + vec2(off.x, 0.0)).r + wts.y * texture2D(detail, vUv + o.zw + vec2(off.y, 0.0)).r;
  // half-and-half of two cloud pictures is greyer than either: keep the contrast the same all through the fade, so
  // the sky doesn't dim and brighten as the layers take turns
  d = clamp(0.35 + (d - 0.35) / sqrt(wts.x * wts.x + wts.y * wts.y), 0.0, 1.0);
  // rising air brings in new cloud (that real cloud, thicker the faster the air rises) where there is less; the
  // cloud already there is only carried, never repainted, so it keeps its own shape; sinking air thins it, and all
  // cloud slowly rains out
  float seed = pow(max(d, 0.0), 1.0 / (1.0 + up));
  c = mix(c, max(c, seed), 1.0 - exp(-hours * rate.x * (rate.w + up)));
  c *= exp(-hours * (rate.y * dn + rate.z));
  gl_FragColor = vec4(clamp(c, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;
const COPY_F = `uniform sampler2D src; varying vec2 vUv; void main(){ gl_FragColor = vec4(texture2D(src, vUv).r, 0.0, 0.0, 1.0); }`;
// how fast rising air brings in new cloud (per hour), how fast sinking air clears it, how fast all cloud rains out,
// how much new cloud forms where the air isn't rising (as a share of strongly rising air's)
export const RATES = [1.0, 0.15, 0.04, 0.35];   // measured: 2 weeks on, cloud cover 0.355 (real 0.356), by latitude within 0.06

function monthOf(date) {                                 // "March 2062" -> 2.5 (the middle of March)
  const m = /([A-Za-z]+)\s+\d{4}/.exec(date || "");
  const i = m ? ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(m[1].slice(0, 3).toLowerCase()) : -1;
  return i >= 0 ? i + 0.5 : null;
}
const yearOf = (date) => { const m = /(\d{4})/.exec(date || ""); return m ? +m[1] : null; };
const realMonth = () => { const d = new Date(); return d.getUTCMonth() + (d.getUTCDate() - 0.5) / 31; };

async function landMask() {                              // how much of each sky grid cell is land (the relief map: 128 and up is land)
  const img = await load("/geo/relief_elev.webp"), W = 720, H = 360, p = pixelsOf(img, W, H), L = new Float32Array(NX * NY);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const j = Math.min(NY - 1, Math.floor((H - 1 - y) / H * 180 / DEG)), i = Math.floor(x / W * 360 / DEG) % NX;
    if (p[(y * W + x) * 4] >= 128) L[j * NX + i] += 1 / 25;
  }
  return L;
}
// today's real pressure map (5-degree grid from the coordinator) on the sky's grid, or null
async function realPressure() {
  const w = await getJSON("/api/v1/wind");
  if (!w || !w.p) return null;
  const h = Math.max(0, Math.min(w.hours - 1, Math.round((Date.now() - Date.parse(w.t0)) / 3600e3)));
  const src = w.p[h]; if (!src || !src.some((x) => x > 800)) return null;
  const P = new Float32Array(NX * NY);
  for (let j = 0; j < NY; j++) {
    const fy = Math.max(0, Math.min(w.nlat - 1, (LAT0 + j * DEG - w.lat0) / w.dlat)), y0 = Math.floor(fy), y1 = Math.min(w.nlat - 1, y0 + 1), ty = fy - y0;
    for (let i = 0; i < NX; i++) {
      const fx = ((i * DEG) / w.dlon) % w.nlon, x0 = Math.floor(fx), x1 = (x0 + 1) % w.nlon, tx = fx - x0;
      const at = (y, x) => src[y * w.nlon + x];
      P[j * NX + i] = (at(y0, x0) * (1 - tx) + at(y0, x1) * tx) * (1 - ty) + (at(y1, x0) * (1 - tx) + at(y1, x1) * tx) * ty;
    }
  }
  return P;
}

// the running weather, carried across a rebuild of the globe (a change of quality level makes a new renderer, which
// loses everything on the graphics card): saved just before, picked up by the next sky, so it carries on as it was
// instead of starting over from the satellites (Dec 19, 2026: Auto switching levels left the sky empty for ~30 s)
let carried = null;
export function addWeather(world, cheap, renderer, tier, getDate) {
  const keep = carried; carried = null;
  const GW = DETAIL[cheap ? "cheap" : tier] || DETAIL.high, GH = GW / 2;
  // the satellite pictures are fetched at most 2048 wide: the satellite servers refuse bigger pictures (502), which
  // left Epic with no real cloud to start from or borrow texture from, so it never showed any; the sky itself still
  // runs at the tier's full size
  const PW = Math.min(GW, 2048), PH = PW / 2;
  const geo = SATS.map((s) => pieces(s, PW));
  const rt = () => new THREE.WebGLRenderTarget(GW, GH, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, wrapS: THREE.RepeatWrapping,
    minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false });
  let cur = rt(), nxt = rt(), cA = rt(), cB = rt(); const hat = rt();
  const windTex = skyTexture();
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2)), qScene = new THREE.Scene(), qCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  quad.frustumCulled = false; qScene.add(quad);
  const mk = (f, u) => new THREE.ShaderMaterial({ uniforms: u, vertexShader: QUAD_V, fragmentShader: f, depthTest: false, depthWrite: false });
  const advect = mk(ADVECT_F, { src: { value: null }, dt: { value: 0 }, wind: { value: windTex } });
  const stepM = mk(STEP_F, { C: { value: null }, H: { value: null }, detail: { value: null }, coords: { value: null }, wts: { value: new THREE.Vector2(0.5, 0.5) }, dt: { value: 0 }, hours: { value: 0 }, wind: { value: windTex },
    res: { value: new THREE.Vector2(GW, GH) }, off: { value: new THREE.Vector4(0.31, 0.17, 0.63, 0.41) }, rate: { value: new THREE.Vector4(...RATES) } });
  const copyM = mk(COPY_F, { src: { value: null } });
  const coordM = mk(COORDS_F, { src: { value: null }, dt: { value: 0 }, fresh: { value: new THREE.Vector2(1, 1) }, wind: { value: windTex } });
  const pass = (m, target) => {
    const was = renderer.getRenderTarget(), ac = renderer.autoClear, xr = renderer.xr && renderer.xr.enabled;
    quad.material = m; renderer.autoClear = false; if (renderer.xr) renderer.xr.enabled = false;
    renderer.setRenderTarget(target); renderer.render(qScene, qCam);
    renderer.setRenderTarget(was); renderer.autoClear = ac; if (renderer.xr) renderer.xr.enabled = xr;
  };

  const mat = new THREE.ShaderMaterial({
    uniforms: { A: { value: cur.texture }, B: { value: cur.texture }, f: { value: 0 }, span: { value: 0 }, wind: { value: windTex }, opacity: { value: 0 }, uSun: SUN.uSun },
    transparent: true, depthWrite: false,
    vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv; varying vec3 vV; varying vec3 vSunP; void main(){ vUv = uv; vSunP = position; vV = normalize(normalMatrix * normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
    fragmentShader: "#include <logdepthbuf_pars_fragment>\nuniform sampler2D A; uniform sampler2D B; uniform float f; uniform float span; uniform float opacity; varying vec2 vUv; varying vec3 vV;\n" + NIGHT_GLSL + FLOW + `
void main(){
#include <logdepthbuf_fragment>
  // between two steps of the weather: the earlier one carried forward, the later one carried back, blended, so cloud
  // that builds or clears does it smoothly instead of in a jump every half second
  float c = mix(texture2D(A, back(vUv, f * span)).r, texture2D(B, back(vUv, -(1.0 - f) * span)).r, f);
  float body = smoothstep(0.06, 0.8, c);
  float v = (196.0 + 59.0 * smoothstep(0.15, 0.95, c)) / 255.0;        // thick cloud bright white, thin cloud a little grey
  float edge = 0.8 + 0.2 * clamp(normalize(vV).z, 0.0, 1.0);
  float nt = sunNight(vSunP);                                          // grey-blue and fainter on the night side
  gl_FragColor = vec4(vec3(v, v, min(1.0, v + 0.02)) * edge * mix(1.0, 0.3, nt), 0.96 * body * opacity * mix(1.0, 0.72, nt));
}`,
  });
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.01, cheap ? 64 : 128, cheap ? 32 : 64), mat);
  clouds.renderOrder = 5; clouds.visible = false;
  world.add(clouds);
  let gone = false, shown = true, fade = 0, acc = 0, sky = null, detail = null, ready = false, simT = 0, started = null, seedP = null;
  const lay = [-1, -1];

  function step(n = 1) {                                   // n steps of the weather
    for (let k = 0; k < n; k++) {
      const h = STEP_SECS * SIM_HOURS_PER_SEC, secs = h * 3600;
      const mo = getDate ? monthOf(getDate()) : null; if (mo != null) sky.setMonth(mo);
      const yr = getDate ? yearOf(getDate()) : null; if (yr) sky.setYear(yr + ((mo ?? 6) / 12));
      sky.step(h); stepOcean(h, sky); fillSky(windTex, sky);
      advect.uniforms.src.value = cur.texture; advect.uniforms.dt.value = secs; pass(advect, hat);
      const u = stepM.uniforms; simT += h;
      u.C.value = cur.texture; u.H.value = hat.texture; u.detail.value = detail; u.dt.value = secs; u.hours.value = h;
      // the two texture layers: each starts afresh every PERIOD hours (from a new place round the world, at the same
      // latitude), half a period apart, and counts most halfway through its life
      const ph = simT / PERIOD, n1 = Math.floor(ph), n2 = Math.floor(ph + 0.5), p1 = ph - n1, p2 = ph + 0.5 - n2;
      coordM.uniforms.fresh.value.set(n1 !== lay[0] ? 1 : 0, n2 !== lay[1] ? 1 : 0); lay[0] = n1; lay[1] = n2;
      coordM.uniforms.src.value = cA.texture; coordM.uniforms.dt.value = secs; pass(coordM, cB); { const t = cA; cA = cB; cB = t; }
      u.coords.value = cA.texture; u.wts.value.set(1 - Math.abs(2 * p1 - 1), 1 - Math.abs(2 * p2 - 1));
      u.off.value.set((n1 * 0.618 + 0.31) % 1, (n2 * 0.618 + 0.77) % 1, 0, 0);
      pass(stepM, nxt);
      const t = cur; cur = nxt; nxt = t;
    }
    mat.uniforms.A.value = nxt.texture; mat.uniforms.B.value = cur.texture;   // the step before, and this one
  }

  function resume(k) {                                   // carry on from the weather saved before the rebuild
    detail = new THREE.DataTexture(k.pic, k.pw, k.pw / 2, THREE.RedFormat, THREE.UnsignedByteType);
    detail.wrapS = detail.wrapT = THREE.RepeatWrapping; detail.magFilter = detail.minFilter = THREE.LinearFilter; detail.needsUpdate = true;
    const was = new THREE.DataTexture(k.cloud, k.cw, k.ch, THREE.RGBAFormat, THREE.HalfFloatType);
    was.wrapS = THREE.RepeatWrapping; was.magFilter = was.minFilter = THREE.LinearFilter; was.needsUpdate = true;
    copyM.uniforms.src.value = was; pass(copyM, cur); pass(copyM, nxt); was.dispose();
    sky = k.sky; seedP = k.seedP; started = k.started; simT = k.simT;
    fillSky(windTex, sky); mat.uniforms.A.value = mat.uniforms.B.value = cur.texture; fade = 1; ready = true;
    console.info(`Clouds: the same simulated sky, carried over to the new quality level (${GW} x ${GH})`);
  }
  async function start() {
    if (keep) { try { return resume(keep); } catch (e) { console.warn("Couldn't carry the sky over; starting it afresh.", e); } }
    const [polar, clim, land] = await Promise.all([polarPicture().catch(() => null), getJSON("/sky_climate.json").catch(() => null), landMask().catch(() => null)]);
    if (clim) useClimate(clim);
    if (land) setLand(land);
    // the real clouds: the newest hour all the satellites have posted (1 to 4 hours ago), or the best there is
    let pic = null, best = null; const lastGood = SATS.map(() => null);
    for (let h = 1; h <= 4 && !pic && !gone; h++) {
      // (one slow satellite doesn't hold the sky back: its neighbours and the polar picture cover its part. Dec 19, 2026:
      // EUMETSAT's Indian Ocean server took 22-28 s a picture, so every hour came back incomplete and the clouds
      // only appeared after all four hours had been tried, minutes after the globe)
      try { const d = await frame(hourAgo(h), PW, geo, polar, lastGood); if (d.missing <= 1) pic = d; else if (!best || d.missing < best.missing) best = d; } catch (e) { /* not posted yet */ }
    }
    pic = pic || best || new Uint8Array(PW * PH);
    if (gone) return;
    detail = new THREE.DataTexture(pic, PW, PH, THREE.RedFormat, THREE.UnsignedByteType);
    detail.wrapS = detail.wrapT = THREE.RepeatWrapping; detail.magFilter = detail.minFilter = THREE.LinearFilter; detail.needsUpdate = true;
    copyM.uniforms.src.value = detail; pass(copyM, cur);
    // the real pressure map, if the coordinator has one; else a few simulated days to fill the sky with weather
    const mo = (getDate && monthOf(getDate())) ?? realMonth();
    setYear((getDate && yearOf(getDate())) || new Date().getUTCFullYear());       // the climate of the simulated year
    sky = new Sky(mo);
    const P = await realPressure().catch(() => null);
    started = P ? { from: "real pressure", systems: sky.seed(P, realMonth()) } : (sky.spinUp(144), { from: "six simulated days" });
    seedP = P; fillSky(windTex, sky); mat.uniforms.A.value = mat.uniforms.B.value = cur.texture; ready = true;
    console.info(`Clouds: the simulated sky, started from the real clouds and ${started.from} (${GW} x ${GH})`);
  }
  start().catch((e) => console.warn("The sky didn't start.", e));

  const api = {
    // for checking: back to the starting real sky (the same real pressure, or new simulated days), and other rates
    reset(rates) {
      if (!ready) return;
      if (rates) stepM.uniforms.rate.value.set(...rates);
      copyM.uniforms.src.value = detail; pass(copyM, cur); simT = 0; lay[0] = lay[1] = -1;
      const mo = (getDate && monthOf(getDate())) ?? realMonth();
      setYear((getDate && yearOf(getDate())) || new Date().getUTCFullYear());
      sky = new Sky(mo); if (seedP) sky.seed(seedP, realMonth()); else sky.spinUp(144);
      fillSky(windTex, sky); mat.uniforms.A.value = mat.uniforms.B.value = cur.texture;
    },
    // before the globe is rebuilt: keep the running weather for the next sky (the clouds read back from the graphics card)
    save() {
      if (!ready || carried) return;
      try {
        const cloud = new Uint16Array(GW * GH * 4); renderer.readRenderTargetPixels(cur, 0, 0, GW, GH, cloud);
        carried = { pic: detail.image.data, pw: detail.image.width, cloud, cw: GW, ch: GH, sky, seedP, started, simT };
      } catch (e) { carried = null; }
    },
    setShown(on) { shown = !!on; if (!shown) clouds.visible = false; },
    // for checking: the weather's numbers, and the cloud cover by latitude (2-degree bands, south first)
    // the simulated sky's winds near the ground and the month's usual ones, for the ocean currents (currents.js)
    winds() { return ready && sky ? { W: sky.W, clim: sky.climW } : null; },
    // the cloud field now (red: how much cloud, 0-1, on the map's layout), so the currents fade under thick cloud
    cloudTex() { return ready && shown ? cur.texture : null; },
    peek() {
      if (!ready) return { ready: false };
      const W = 360, H = 180, small = new THREE.WebGLRenderTarget(W, H, { type: THREE.UnsignedByteType, depthBuffer: false });
      const was = renderer.getRenderTarget(); copyM.uniforms.src.value = cur.texture;
      quad.material = copyM; renderer.setRenderTarget(small); renderer.render(qScene, qCam);
      const px = new Uint8Array(W * H * 4); renderer.readRenderTargetPixels(small, 0, 0, W, H, px); renderer.setRenderTarget(was); small.dispose();
      const zonal = []; let all = 0, wsum = 0;
      for (let y = 0; y < H; y += 2) {
        let s = 0; for (let yy = y; yy < y + 2; yy++) for (let x = 0; x < W; x++) s += px[(yy * W + x) * 4] / 255;
        const z = s / (2 * W), c = Math.cos(((y + 1) / H * 180 - 90) * Math.PI / 180); zonal.push(+z.toFixed(3)); all += z * c; wsum += c;
      }
      return { ready, started, sky: sky.stats(), cover: +(all / wsum).toFixed(3), zonal };
    },
    advance(hours) { if (ready) step(Math.max(1, Math.round(hours / (STEP_SECS * SIM_HOURS_PER_SEC)))); },   // for checking: jump ahead
    sky: () => sky,
    speed: 1,                                              // for filming: weather this many times the world's pace
    update(dt, alt) {
      if (!ready) return;
      dt *= api.speed || 1;
      acc += dt;
      let n = 0; while (acc >= STEP_SECS && n < 2) { acc -= STEP_SECS; n++; }
      if (acc > STEP_SECS) acc = 0;                       // a long pause (a hidden tab): skip ahead rather than catch up
      if (n) step(n);
      mat.uniforms.f.value = acc / STEP_SECS; mat.uniforms.span.value = STEP_SECS * SIM_HOURS_PER_SEC * 3600;
      fade = shown ? Math.min(1, fade + dt * 1.5) : 0;
      mat.uniforms.opacity.value = fade * Math.max(0, Math.min(1, (alt - 0.04) / 0.35));   // clouds part as you zoom down to the streets
      clouds.visible = mat.uniforms.opacity.value > 0.01;
    },
    dispose() {
      gone = true; world.remove(clouds); clouds.geometry.dispose(); mat.dispose();
      [cur, nxt, hat, cA, cB].forEach((t) => t.dispose()); coordM.dispose(); windTex.dispose(); if (detail) detail.dispose();
      [advect, stepM, copyM].forEach((m) => m.dispose()); quad.geometry.dispose();
      if (window.__sky === api) window.__sky = null;
    },
  };
  window.__sky = api;                                      // for checking from the browser console
  return api;
}
