// Real clouds (off until you tick "Real clouds"): the real sky of the last few hours, played as a loop, the way
// weather services show satellite pictures. Nothing is made up. (Dec 14, 2026: before, one real picture started a
// sky that then ran on by itself, inventing new clouds as soft blobs wherever a region is usually cloudy, so after a
// few minutes the clouds were round, formless and mostly not there in real life, the Arctic one big blob.)
//
// Where the pictures come from, each satellite over its own part of the world, blended where they overlap:
//   GOES-West and GOES-East (NOAA, via NASA GIBS): GeoColor, the Americas and the eastern Pacific
//     (plus their infrared for cold, high cloud at dusk, when the colour picture goes dim)
//   Meteosat MTG at 0 deg (EUMETSAT): GeoColour plus its infrared, Europe, Africa and the Atlantic
//   Meteosat at 45.5 deg (EUMETSAT, the Indian Ocean service): infrared, kept only where EUMETSAT's own cloud mask
//     says cloud (so cold ground and snow aren't drawn as cloud)
//   Himawari (Japan, via NASA GIBS): infrared, East Asia, Australia and the western Pacific (no colour picture or
//     cloud mask is offered: on cold winter nights some frozen ground can show as thin cloud there)
//   VIIRS (NOAA-20, via NASA GIBS): yesterday's polar picture, for the poles, which the others can't see
// The sharpness follows the graphics quality: about 18 km a pixel on Low and phones (one picture), 9 km on Medium
// and High (a 4 and a 6 hour loop), 4.5 km on Epic. Between hourly pictures each cloud glides along the real winds
// about 3 km up (the forecast for this hour, from Open-Meteo via the coordinator), so the loop moves smoothly; at the
// end it fades back to the start. A newer hour joins the loop as soon as the satellites post it.
// It is the real sky, not the simulated world's weather.
import * as THREE from "/vendor/three.min.js";
import { SUN, NIGHT_GLSL } from "/sun.js";

const GIBS = (layer, fmt) => (t, b, w, h) => "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0" +
  `&LAYERS=${layer}&STYLES=&CRS=EPSG:4326&BBOX=${b}&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/${fmt}${t ? "&TIME=" + t : ""}`;
const EUM = (layer, fmt) => (t, b, w, h) => "https://view.eumetsat.int/geoserver/wms?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0" +
  `&LAYERS=${layer}&STYLES=&CRS=EPSG:4326&BBOX=${b}&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/${fmt}${t ? "&TIME=" + t : ""}`;
const SATS = [
  { name: "GOES-West", lon: -137.2, kind: "color", url: GIBS("GOES-West_ABI_GeoColor", "jpeg"), ir: GIBS("GOES-West_ABI_Band13_Clean_Infrared", "png") },
  { name: "GOES-East", lon: -75.2, kind: "color", url: GIBS("GOES-East_ABI_GeoColor", "jpeg"), ir: GIBS("GOES-East_ABI_Band13_Clean_Infrared", "png") },
  { name: "Meteosat (0\u00b0)", lon: 0, kind: "color", url: EUM("mtg_fd:rgb_geocolour", "jpeg"), ir: EUM("mtg_fd:ir105_hrfi", "png"), irGrey: true },
  { name: "Meteosat (Indian Ocean)", lon: 45.5, kind: "masked", url: EUM("msg_iodc:ir108", "png"), mask: EUM("msg_iodc:clm", "png") },
  { name: "Himawari", lon: 140.7, kind: "ir", url: GIBS("Himawari_AHI_Band13_Clean_Infrared", "png") },
];
const POLAR = ["VIIRS_NOAA20_Brightness_Temp_BandI5_Night", "VIIRS_NOAA20_Brightness_Temp_BandI5_Day"];
// per graphics quality: the cloud map's width (height is half), and how many hours the loop shows
const DETAIL = { cheap: [1024, 1], low: [1024, 1], medium: [2048, 4], high: [2048, 6], epic: [4096, 6] };
const HOUR_SECS = 2.2;                                   // seconds on screen for each hour of real weather
const WRAP_SECS = 1.2;                                   // the fade from the newest picture back to the oldest
const HOLD_SECS = 1.0;                                   // a pause on the newest picture before the loop starts again
const MAXW = 45;                                         // m/s the wind texture can hold

// ---------------------------------------------------------------- reading the pictures
const load = (src) => { const i = new Image(); i.crossOrigin = "anonymous"; i.src = src; return i.decode().then(() => i); };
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

// ---------------------------------------------------------------- the winds
function windTexture(nlon, nlat, at) {                 // at(i, j) -> [u, v] m/s; row 0 is the south
  const d = new Uint8Array(nlon * nlat * 4);
  for (let j = 0; j < nlat; j++) for (let i = 0; i < nlon; i++) {
    const [u, v] = at(i, j), k = (j * nlon + i) * 4;
    d[k] = Math.round((Math.max(-MAXW, Math.min(MAXW, u)) / MAXW * 0.5 + 0.5) * 255);
    d[k + 1] = Math.round((Math.max(-MAXW, Math.min(MAXW, v)) / MAXW * 0.5 + 0.5) * 255); d[k + 3] = 255;
  }
  const t = new THREE.DataTexture(d, nlon, nlat, THREE.RGBAFormat);
  t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}
async function realWind() {                            // this hour's winds from the coordinator, or null
  const w = await fetch("/api/v1/wind").then((r) => r.json());
  if (!w || !w.t0 || !w.u) return null;
  const h = Math.max(0, Math.min(w.hours - 1, Math.round((Date.now() - Date.parse(w.t0)) / 3600e3)));
  return { tex: windTexture(w.nlon, w.nlat, (i, j) => [w.u[h][j * w.nlon + i], w.v[h][j * w.nlon + i]]), lat0: w.lat0, lat1: w.lat0 + w.dlat * (w.nlat - 1), nlon: w.nlon, nlat: w.nlat };
}
const FLOW = `
uniform sampler2D wind; uniform vec4 grid;            // lat0, lat1, nlon, nlat
vec2 windAt(vec2 uv){                                   // m/s east and north
  float lat = (uv.y - 0.5) * 180.0;
  float ty = (clamp(lat, grid.x, grid.y) - grid.x) / (grid.y - grid.x) * (grid.w - 1.0) / grid.w + 0.5 / grid.w;
  vec2 w = (texture2D(wind, vec2(uv.x + 0.5 / grid.z, ty)).rg * 2.0 - 1.0) * ${MAXW.toFixed(1)};
  return w * smoothstep(82.0, 64.0, abs(lat));
}
vec2 back(vec2 uv, float secs){                         // where the air at uv was 'secs' seconds ago (negative: will be)
  float dt = secs / 3.0;
  for (int k = 0; k < 3; k++){
    vec2 w = windAt(uv); float c = max(0.2, cos((uv.y - 0.5) * 3.14159));
    uv -= vec2(w.x * dt / (111320.0 * c) / 360.0, w.y * dt / 110540.0 / 180.0);
  }
  return vec2(fract(uv.x), clamp(uv.y, 0.0, 1.0));
}
`;

let memo = null;                                         // pictures kept for half an hour, so a change of quality doesn't load them again

export function addWeather(world, cheap, renderer, tier) {
  const [GW, NF] = DETAIL[cheap ? "cheap" : tier] || DETAIL.high, GH = GW / 2;
  const geo = SATS.map((s) => pieces(s, GW));
  const lastGood = SATS.map(() => null);
  const blankData = new Uint8Array(GW * GH);
  const tex = (data) => {
    const t = new THREE.DataTexture(data, GW, GH, THREE.RedFormat, THREE.UnsignedByteType);
    t.wrapS = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
    t.generateMipmaps = true; t.anisotropy = 8; t.needsUpdate = true; return t;
  };
  const frames = [];                                       // { at: Date, data, tex }, oldest first
  const shared = { wind: { value: windTexture(1, 1, () => [0, 0]) }, grid: { value: new THREE.Vector4(-75, 75, 1, 1) } };
  const blank = tex(blankData);
  const mat = new THREE.ShaderMaterial({
    uniforms: { ...shared, A: { value: blank }, B: { value: blank }, f: { value: 0 }, glide: { value: 3600 }, opacity: { value: 0 }, uSun: SUN.uSun },
    transparent: true, depthWrite: false,
    vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv; varying vec3 vV; varying vec3 vSunP; void main(){ vUv = uv; vSunP = position; vV = normalize(normalMatrix * normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
    fragmentShader: "#include <logdepthbuf_pars_fragment>\nuniform sampler2D A; uniform sampler2D B; uniform float f; uniform float glide; uniform float opacity; varying vec2 vUv; varying vec3 vV;\n" + NIGHT_GLSL + FLOW + `
void main(){
#include <logdepthbuf_fragment>
  // between two hourly pictures: the earlier one carried forward on the winds, the later one carried back, blended
  float a = texture2D(A, back(vUv, f * glide)).r, b = texture2D(B, back(vUv, -(1.0 - f) * glide)).r;
  float c = mix(a, b, f);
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
  let gone = false, shown = true, fade = 0, clock = 0, polar = null;

  const loadWind = () => realWind().then((w) => {
    if (!w || gone) { if (w) w.tex.dispose(); return; }
    const old = shared.wind.value; shared.wind.value = w.tex; shared.grid.value.set(w.lat0, w.lat1, w.nlon, w.nlat); old.dispose();
  }).catch(() => {});
  loadWind(); const windTimer = setInterval(loadWind, 30 * 60e3);

  const add = (at, data) => {                              // a new hour joins the loop (the oldest leaves when it's full)
    if (gone || frames.some((x) => +x.at === +at)) return;
    frames.push({ at, data, tex: tex(data) }); frames.sort((x, y) => x.at - y.at);
    while (frames.length > NF) frames.shift().tex.dispose();
  };
  // the newest hour the satellites have posted: tried from 1 hour ago back to 4
  async function newest() {
    let partial = null;
    for (let h = 1; h <= 4; h++) {
      const at = hourAgo(h);
      if (frames.some((x) => +x.at === +at)) return at;
      // the newest hour counts only once every satellite has posted it (NASA's copies come later than EUMETSAT's)
      try {
        const d = await frame(at, GW, geo, polar, lastGood);
        if (!d.missing) { add(at, d); return at; }
        if (!partial || d.missing < partial[1].missing) partial = [at, d];
      } catch (e) { /* not posted yet */ }
    }
    if (partial && !frames.length) { add(partial[0], partial[1]); return partial[0]; }   // a satellite is down: the best there is
    return null;
  }
  async function start() {
    const fresh = memo && memo.GW === GW && Date.now() - memo.made < 30 * 60e3;
    if (fresh) { polar = memo.polar; memo.frames.forEach((x) => add(x.at, x.data)); }
    else {
      polar = await polarPicture().catch(() => null);
      const at = await newest();
      if (at) for (let h = 1; h < NF && !gone; h++) {       // the earlier hours, newest first, after the first picture is up
        const t = new Date(+at - h * 3600e3);
        try { add(t, await frame(t, GW, geo, polar, lastGood)); } catch (e) { /* that hour stays out */ }
      }
      if (!gone) memo = { GW, made: Date.now(), polar, frames: frames.map((x) => ({ at: x.at, data: x.data })) };
    }
    console.info(`Real clouds: ${frames.length} hour${frames.length === 1 ? "" : "s"} of satellite pictures at ${GW} x ${GH}`);
  }
  start().catch(() => console.warn("The satellite clouds didn't load."));
  const skyTimer = setInterval(() => { newest().then(() => { if (memo && memo.GW === GW) memo = { GW, made: Date.now(), polar, frames: frames.map((x) => ({ at: x.at, data: x.data })) }; }).catch(() => {}); }, 20 * 60e3);

  return {
    setShown(on) { shown = !!on; if (!shown) clouds.visible = false; },
    // for checking: how many hours are loaded, and one row of the newest picture at a latitude
    peek(lat = 40) {
      const last = frames[frames.length - 1]; if (!last) return { ready: false };
      const y = Math.round((lat + 90) / 180 * (GH - 1));
      return { ready: true, hours: frames.length, newest: last.at.toISOString(), row: Array.from(last.data.subarray(y * GW, (y + 1) * GW), (v) => v / 255) };
    },
    update(dt, alt) {
      const n = frames.length;
      if (!n) return;
      const u = mat.uniforms;
      if (n === 1) { u.A.value = u.B.value = frames[0].tex; u.f.value = 0; u.glide.value = 0; }
      else {
        // the loop: each hour in turn, gliding on the winds; a pause on the newest; a fade back to the oldest
        const play = (n - 1) * HOUR_SECS, total = play + HOLD_SECS + WRAP_SECS;
        clock = (clock + dt) % total;
        if (clock < play) {
          const p = clock / HOUR_SECS, i = Math.min(n - 2, Math.floor(p));
          u.A.value = frames[i].tex; u.B.value = frames[i + 1].tex; u.f.value = p - i; u.glide.value = 3600;
        } else if (clock < play + HOLD_SECS) { u.A.value = u.B.value = frames[n - 1].tex; u.f.value = 0; u.glide.value = 0; }
        else { u.A.value = frames[n - 1].tex; u.B.value = frames[0].tex; u.f.value = (clock - play - HOLD_SECS) / WRAP_SECS; u.glide.value = 0; }
      }
      fade = shown ? Math.min(1, fade + dt * 1.5) : 0;
      u.opacity.value = fade * Math.max(0, Math.min(1, (alt - 0.04) / 0.35));   // clouds part as you zoom down to the streets
      clouds.visible = u.opacity.value > 0.01;
    },
    dispose() {
      gone = true; clearInterval(windTimer); clearInterval(skyTimer); world.remove(clouds); clouds.geometry.dispose();
      frames.forEach((x) => x.tex.dispose()); blank.dispose(); shared.wind.value.dispose(); mat.dispose();
    },
  };
}
