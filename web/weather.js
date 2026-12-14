// Real clouds (off until you tick "Real clouds"), from NASA's satellite imagery (GIBS), seen in infrared so they show
// day and night and over the poles. The first picture is yesterday's, from the polar-orbiting VIIRS (NOAA-20); a few
// seconds later the weather satellites' latest hour (GOES-East, GOES-West, Himawari) fades in over the Americas, the
// Pacific, Asia and Australia. From there the clouds travel on the real winds about 3 km up (the forecast for this
// hour, from Open-Meteo, fetched by the coordinator a few times a day): each cloud follows the wind's path, curving
// round lows and highs, so storms turn the way they really are turning. An hour and a half of weather passes each second.
// After that first real picture the sky is made up as it goes: clouds keep travelling on the winds, slowly thin
// away, and new ones form, more where that region's real sky was cloudy, so it stays believable without ever
// jumping back. It isn't a forecast, and it isn't the simulated world's weather.
import * as THREE from "/vendor/three.min.js";
import { SUN, NIGHT_GLSL } from "/sun.js";

const W = 1024, H = 512, HOURS = 1;
// each weather satellite and the longitude it sits over (its pictures are sharpest beneath it, and fade at the edge)
const GEO = [["GOES-East_ABI_Band13_Clean_Infrared", -75.2], ["GOES-West_ABI_Band13_Clean_Infrared", -137.2], ["Himawari_AHI_Band13_Clean_Infrared", 140.7]];
const POLAR = ["VIIRS_NOAA20_Brightness_Temp_BandI5_Night", "VIIRS_NOAA20_Brightness_Temp_BandI5_Day"];
const url = (layer, time) => "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0" +
  `&LAYERS=${layer}&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${W}&HEIGHT=${H}&FORMAT=image/png&TIME=${time}`;

async function pixels(layer, time) {
  const img = new Image(); img.crossOrigin = "anonymous"; img.src = url(layer, time);
  await img.decode();
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"); x.drawImage(img, 0, 0, W, H);
  return x.getImageData(0, 0, W, H).data;
}

// how cloudy each pixel is, 0-1, or -1 where the picture has nothing
// geostationary infrared: a grey ramp up to about -30°C (darker is warmer: sea, land, then lighter for low and middle
// cloud), then colours for the colder, taller tops (blue, then green, yellow and red for the coldest storms)
function geoCloud(p, k) {
  if (p[k + 3] < 128) return -1;
  const r = p[k], g = p[k + 1], b = p[k + 2], hi = Math.max(r, g, b), lo = Math.min(r, g, b);
  if (hi - lo > 46) return b >= r && b >= g ? 0.75 : 1;
  return Math.max(0, Math.min(1, (lo - 140) / 80));
}
// VIIRS infrared: a ramp from pale (warm ground) to deep purple (cold cloud tops)
function polarCloud(p, k) {
  if (p[k + 3] < 128 || p[k] + p[k + 1] + p[k + 2] < 12) return -1;
  const lum = (0.3 * p[k] + 0.59 * p[k + 1] + 0.11 * p[k + 2]) / 255;
  return Math.max(0, Math.min(1, (0.72 - lum) / 0.4));
}

export async function build(onStill, onFrames, cheap) {
  // every picture is asked for at once (the polar ones and the newest geostationary ones), so the full sky is ready
  // as soon as the slowest arrives, not one after another
  const t0 = performance.now();
  const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const end = new Date(Date.now() - 3 * 3600e3); end.setUTCMinutes(0, 0, 0);
  const times = Array.from({ length: HOURS }, (_, h) => new Date(end - (HOURS - 1 - h) * 3600e3).toISOString().replace(".000", ""));
  const polP = Promise.all(POLAR.map((l) => pixels(l, day).catch(() => null)));
  const geoP = cheap ? null : times.map((t) => Promise.all(GEO.map(([l]) => pixels(l, t).catch(() => null))));
  // still: VIIRS night, then day where night has nothing
  const pol = await polP;
  const still = new Float32Array(W * H).fill(-1);
  for (const p of pol) {
    if (!p) continue;
    for (let i = 0; i < W * H; i++) if (still[i] < 0) still[i] = polarCloud(p, i * 4);
  }
  onStill(still);
  if (cheap) return;                                     // phones keep to the one picture
  // the geostationary satellites' newest hour (their pictures take a few hours to arrive), each weighted by how
  // squarely it sees the place, blending into the polar picture toward the edges of its view
  const wt = GEO.map(([, slon]) => {                     // weights, computed once
    const a = new Float32Array(W * H);
    for (let j = 0; j < H; j++) {
      const cl = Math.cos((90 - (j + 0.5) / H * 180) * Math.PI / 180);
      for (let i = 0; i < W; i++) {
        const ang = Math.acos(cl * Math.cos(((i + 0.5) / W * 360 - 180 - slon) * Math.PI / 180)) * 180 / Math.PI;
        a[j * W + i] = Math.max(0, Math.min(1, (72 - ang) / 17));
      }
    }
    return a;
  });
  const frames = [];
  for (const p of geoP) {
    const got = await p;
    if (got.every((g) => !g)) continue;
    const f = Float32Array.from(still);
    for (let n = 0; n < W * H; n++) {
      let sum = 0, wsum = 0;
      for (let s = 0; s < got.length; s++) {
        const g = got[s]; if (!g) continue;
        const w = wt[s][n]; if (w <= 0) continue;
        const v = geoCloud(g, n * 4); if (v < 0) continue;
        sum += v * w; wsum += w;
      }
      if (wsum > 0) { const w = Math.min(1, wsum), base = Math.max(0, still[n]); f[n] = base * (1 - w) + (sum / wsum) * w; }
    }
    frames.push(f);
  }
  console.info(`Satellite clouds: ${frames.length ? "polar and geostationary pictures" : "polar picture only"} ready in ${((performance.now() - t0) / 1000).toFixed(1)} s`);
  if (frames.length) onFrames(frames);
}

export function texture(cloud) {
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"), d = x.createImageData(W, H), p = d.data;
  for (let i = 0; i < W * H; i++) {
    let a = Math.max(0, cloud[i]); a = a * a * (3 - 2 * a);
    const k = i * 4, v = 215 + 40 * a;
    p[k] = v; p[k + 1] = v; p[k + 2] = Math.min(255, v + 5); p[k + 3] = 240 * a;
  }
  x.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; t.wrapS = THREE.RepeatWrapping;
  return t;
}

// The sky moving on: the clouds themselves live in a map on the graphics card. Each frame every point takes the cloud
// that was a little upwind of it (so clouds travel along the wind's curving paths), and drifts a little toward the
// sky this place would make up on its own: new cloud forming and old cloud thinning, in patterns that drift on the
// same winds, with more cloud where the real picture was cloudy. Nothing ever resets.
const MAXW = 45;                                         // m/s the wind texture can hold
const SIM = 10800;                                       // seconds of weather a second (three hours: clouds plainly travel on the winds, as in the video)
const LIFE = 180 * 24 * 3600;                            // weather-seconds for the made-up sky to replace a cloud (180 days, still about 25 minutes):
                                                         // the real clouds stay the real ones, travelling on the winds, instead of thinning
                                                         // within a minute into the sparser made-up sky (which made a reload look better)
const STEP_HZ = 8;                                       // the sky is carried forward 8 times a second, not every frame: each carry blurs a
                                                         // little, so fewer, bigger carries keep clouds crisp instead of dragging them into streaks

// typical winds when the real ones aren't there: easterly trades, westerlies, polar easterlies (m/s)
function usualWind(lat) {
  const al = Math.abs(lat);
  return [-7 * Math.exp(-lat * lat / 300) + 12 * Math.exp(-((al - 45) ** 2) / 260) - 4 * Math.exp(-((al - 75) ** 2) / 90), 0];
}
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
  // the grid stops at 75° north and south: the rows beyond carry the edge rows' winds, fading to calm at the pole
  return { tex: windTexture(w.nlon, w.nlat, (i, j) => [w.u[h][j * w.nlon + i], w.v[h][j * w.nlon + i]]), lat0: w.lat0, lat1: w.lat0 + w.dlat * (w.nlat - 1), nlon: w.nlon, nlat: w.nlat };
}

const NOISE = `
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1.0,0.0)), f.x), mix(hash(i+vec2(0.0,1.0)), hash(i+vec2(1.0,1.0)), f.x), f.y); }
float fbm(vec2 p){ float t = 0.0, a = 0.5; for (int k = 0; k < 4; k++){ t += a*vnoise(p); p *= 2.03; a *= 0.5; } return t; }
// a point on the globe for a map position, and noise laid on the globe itself (from three sides, blended), so it is
// the same size everywhere and doesn't bunch into streaks at the poles the way noise drawn on the flat map does
vec3 sph(vec2 uv){ float la = (uv.y - 0.5) * 3.14159265, lo = uv.x * 6.28318531; return vec3(cos(la) * cos(lo), sin(la), cos(la) * sin(lo)); }
float fbm3(vec3 p, float k){ vec3 w = abs(p); w = w * w; w /= (w.x + w.y + w.z);
  return fbm(p.yz * k) * w.x + fbm(p.zx * k + 3.7) * w.y + fbm(p.xy * k + 7.1) * w.z; }
`;
const FLOW = `
uniform sampler2D wind; uniform vec4 grid;            // lat0, lat1, nlon, nlat
${NOISE}vec2 windAt(vec2 uv){                                   // m/s east and north
  float lat = (uv.y - 0.5) * 180.0;
  float ty = (clamp(lat, grid.x, grid.y) - grid.x) / (grid.y - grid.x) * (grid.w - 1.0) / grid.w + 0.5 / grid.w;
  vec2 w = (texture2D(wind, vec2(uv.x + 0.5 / grid.z, ty)).rg * 2.0 - 1.0) * ${MAXW.toFixed(1)};
  return w * smoothstep(82.0, 64.0, abs(lat));          // calm toward the poles, where the map's lines bunch together
}
vec2 back(vec2 uv, float secs){                         // where the air at uv was 'secs' seconds ago
  const int N = STEPS; float dt = secs / float(N);
  for (int k = 0; k < N; k++){
    vec2 w = windAt(uv); float c = max(0.2, cos((uv.y - 0.5) * 3.14159));
    uv -= vec2(w.x * dt / (111320.0 * c) / 360.0, w.y * dt / 110540.0 / 180.0);
  }
  return uv;
}
`;

// one step of the sky: carry, then drift toward the made-up sky (and, for a few seconds after a real picture
// arrives, toward that picture)
const STEP_FRAG = `
uniform sampler2D cloud; uniform sampler2D climo; uniform sampler2D real; uniform float secs; uniform float nudge; uniform float time;
varying vec2 vUv;
float made(vec2 uv){                                     // the cloud this place would make up now, 0..1
  // noise that drifts on the wind (two copies, taking turns, so it never stretches)
  vec2 w = windAt(uv); float c = max(0.2, cos((uv.y - 0.5) * 3.14159));
  vec2 v = vec2(w.x / (111320.0 * c) / 360.0, w.y / 110540.0 / 180.0);
  float T = 8.0 * 3600.0, t = time, p0 = fract(t / T), p1 = fract(t / T + 0.5);
  float n0 = fbm3(sph(uv - v * p0 * T) + 0.37 * floor(t / T), 10.0);
  float n1 = fbm3(sph(uv - v * p1 * T) + 0.61 * floor(t / T + 0.5), 10.0);
  float n = mix(n0, n1, abs(1.0 - 2.0 * p0)) / 0.75;
  n += 0.08 * (fbm3(sph(uv) + vec3(0.0, 0.0, t * 2e-7), 30.0) - 0.5);    // a little billowing, without punching holes
  float base = texture2D(climo, uv).r;                   // how cloudy this region's real sky was
  // where the wind turns like a low (anticlockwise north of the equator, clockwise south of it) air rises and
  // clouds gather in swirls and fronts; where it turns like a high, skies clear
  float lat = (uv.y - 0.5) * 180.0, cl = max(0.2, cos(radians(lat)));
  vec2 ex = vec2(2.5 / 360.0, 0.0), ey = vec2(0.0, 2.5 / 180.0);
  float dvdx = (windAt(uv + ex).y - windAt(uv - ex).y) / (2.0 * 2.5 * 111320.0 * cl);
  float dudy = (windAt(uv + ey).x - windAt(uv - ey).x) / (2.0 * 2.5 * 110540.0);
  float spin = clamp((dvdx - dudy) * sign(lat) / 5e-5, -1.0, 1.0) * smoothstep(5.0, 15.0, abs(lat));
  // tuned so the made-up sky keeps the real one's amount of cloud (about a quarter of the globe, more toward the poles)
  return smoothstep(0.56, 0.96, n * 0.72 + base * 0.5 + spin * 0.3 + 0.04);
}
void main(){
  vec2 p = back(vUv, secs);
  float d = texture2D(cloud, vec2(fract(p.x), clamp(p.y, 0.0, 1.0))).r;
  // near the poles the made-up sky takes over faster, so nothing gets dragged into spokes round the pole
  float polar = 1.0 + 4.0 * smoothstep(55.0, 78.0, abs((vUv.y - 0.5) * 180.0));
  d += (made(vUv) - d) * (1.0 - exp(-secs * polar / ${LIFE.toFixed(1)}));
  d += (texture2D(real, vUv).a - d) * nudge;
  gl_FragColor = vec4(clamp(d, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

let memo = null;

// a soft map of where the real sky was cloudy (blurred well past individual clouds)
function climoTexture(still) {
  const w = 128, h = 64, out = new Float32Array(w * h);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    let s = 0, n = 0;
    for (let y = -10; y <= 10; y += 2) for (let x = -14; x <= 14; x += 2) {
      const J = Math.min(H - 1, Math.max(0, Math.floor((j + 0.5) * H / h) + y * 2)), I = (((Math.floor((i + 0.5) * W / w) + x * 3) % W) + W) % W;
      s += Math.max(0, still[J * W + I]); n++;
    }
    out[j * w + i] = s / n;
  }
  const d = new Uint8Array(w * h * 4);
  for (let k = 0; k < w * h; k++) { d[k * 4] = Math.round(Math.min(1, out[k]) * 255); d[k * 4 + 3] = 255; }
  // rows come out north-first; the texture wants south-first
  const flip = new Uint8Array(d.length);
  for (let j = 0; j < h; j++) flip.set(d.subarray(j * w * 4, (j + 1) * w * 4), (h - 1 - j) * w * 4);
  const t = new THREE.DataTexture(flip, w, h, THREE.RGBAFormat);
  t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  return t;
}

export function addWeather(world, cheap, renderer) {
  const blank = texture(new Float32Array(W * H));
  const usual = windTexture(72, 31, (i, j) => usualWind(-75 + j * 5));
  const climo0 = windTexture(1, 1, () => [0, 0]);         // until the first picture: a little cloud everywhere
  const shared = { wind: { value: usual }, grid: { value: new THREE.Vector4(-75, 75, 72, 31) } };
  const CW = cheap ? 512 : 1024, CH = CW / 2;
  const ext = renderer.extensions, full = ext.has("EXT_color_buffer_float") && ext.has("OES_texture_float_linear");
  const rt = () => new THREE.WebGLRenderTarget(CW, CH, { type: full ? THREE.FloatType : THREE.HalfFloatType, format: THREE.RGBAFormat,
    wrapS: THREE.RepeatWrapping, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
  const pair = [rt(), rt()];
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const quadScene = new THREE.Scene(); quadScene.add(quad);
  const stepMat = new THREE.ShaderMaterial({
    uniforms: { ...shared, cloud: { value: null }, climo: { value: climo0 }, real: { value: blank }, secs: { value: 0 }, nudge: { value: 1 }, time: { value: 0 } },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: "#define STEPS 3\n" + FLOW + STEP_FRAG, depthTest: false, depthWrite: false,
  });
  const step = (secs, nudge, time) => {
    const u = stepMat.uniforms; u.cloud.value = pair[0].texture; u.secs.value = secs; u.nudge.value = nudge; u.time.value = time;
    const prev = renderer.getRenderTarget(); quad.material = stepMat; renderer.setRenderTarget(pair[1]); renderer.render(quadScene, quadCam); renderer.setRenderTarget(prev);
    pair.reverse();
  };

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...shared, cloud: { value: pair[0].texture }, opacity: { value: 0 }, time: { value: 0 }, lag: { value: 0 }, uSun: SUN.uSun },
    transparent: true, depthWrite: false,
    vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv; varying vec3 vV; varying vec3 vSunP; void main(){ vUv = uv; vSunP = position; vV = normalize(normalMatrix * normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
    fragmentShader: "#include <logdepthbuf_pars_fragment>\nuniform sampler2D cloud; uniform float opacity; uniform float time; uniform float lag; varying vec2 vUv; varying vec3 vV;\n#define STEPS 1\n" + NIGHT_GLSL + FLOW + `
void main(){
#include <logdepthbuf_fragment>
  // smooth motion between the sky's steps (8 a second): each frame looks a little upwind, by the weather-time since
  // the last step, so the clouds glide at the screen's own frame rate instead of hopping 8 times a second
  float a = texture2D(cloud, back(vUv, lag)).r;
  // The satellite picture (about 40 km a pixel) says where the clouds are and how thick; finer billows on the globe
  // itself say exactly where each one's edge falls, so clouds come out with crisp, lumpy edges and solid bodies, the
  // way they look from space, instead of soft smudges. (Dec 14, 2026: before, a little noise roughened a blurred field.)
  vec3 P = sph(vUv) + vec3(time * 0.0007, 0.0, time * 0.0003);
  vec3 q = P + 0.012 * vec3(fbm3(P, 9.0) - 0.5, fbm3(P + 4.3, 9.0) - 0.5, 0.0);   // a gentle swirl, so the billows aren't a grid
  float n = 0.6 * fbm3(q, 36.0) + 0.4 * fbm3(q, 120.0);                            // billows, large and small
  float s = 0.62 * a + 0.75 * n - 0.15;                    // thick cloud wins everywhere; thin cloud only where a billow rises
  float body = smoothstep(0.43, 0.53, s);                  // the cloud itself: a crisp edge a few km wide
  float haze = 0.22 * smoothstep(0.2, 0.65, a) * (1.0 - body);   // a faint veil round cloudy regions
  // light: thick cores bright white, thin edges and the hollows between billows a little grey
  float core = smoothstep(0.5, 0.85, s);
  float v = (0.74 + 0.26 * core) * (0.93 + 0.1 * smoothstep(0.35, 0.65, n));
  float edge = 0.78 + 0.22 * clamp(normalize(vV).z, 0.0, 1.0);
  float nt = sunNight(vSunP);                         // clouds go grey-blue and faint on the night side
  gl_FragColor = vec4(vec3(v, v, min(1.0, v + 0.02)) * edge * mix(1.0, 0.28, nt),
                      clamp(0.96 * body + haze, 0.0, 1.0) * opacity * mix(1.0, 0.7, nt));
}`,
  });
  // the pictures are centred on 0° longitude, the same as the globe's own texture
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.01, cheap ? 64 : 128, cheap ? 32 : 64), mat);
  clouds.renderOrder = 5; clouds.visible = false;
  world.add(clouds);
  let gone = false, fade = 0, ready = false, time = 0, pull = 0, acc = 0;
  const made = [blank, usual, climo0];
  const real = (cloudArr, first, soft = 2.5) => {        // a real picture: the sky is pulled to it (at once, or softly over a few seconds)
    const t = texture(cloudArr); made.push(t); stepMat.uniforms.real.value = t; pull = first ? 1 : soft;
    if (first) { const c = climoTexture(cloudArr); made.push(c); stepMat.uniforms.climo.value = c; }
  };
  const loadWind = () => realWind().then((w) => {
    if (!w || gone) { if (w) w.tex.dispose(); return; }
    made.push(w.tex); shared.wind.value = w.tex; shared.grid.value.set(w.lat0, w.lat1, w.nlon, w.nlat);
  }).catch(() => {});
  loadWind(); const windTimer = setInterval(loadWind, 30 * 60e3);   // a new hour's winds every half hour
  // every hour, the newest satellite picture is blended in gently over about 20 seconds (nothing snaps), so the
  // sky stays the real one however long the page is open
  const skyTimer = cheap ? 0 : setInterval(() => build(() => {}, (fr) => { if (!gone && ready) real(fr[fr.length - 1], false, 20); }, false).catch(() => {}), 60 * 60e3);
  // the pictures are kept for half an hour, so changing the graphics quality doesn't download them again
  const fresh = memo && Date.now() - memo.at < 30 * 60e3;
  if (fresh && memo.still) { real(memo.still, true); if (memo.latest && !cheap) real(memo.latest, true); ready = true; }
  else {
    // a fresh load starts exactly the way a reload of saved pictures does: yesterday's polar picture and the newest
    // geostationary one applied together, before anything is shown. (Showing yesterday's picture alone first let the
    // made-up sky run for a minute or more before the newest picture came in, so a fresh page looked worse.)
    let still = null, waitT = 0;
    const show = (latest) => {
      if (gone || ready || !still) return;
      clearTimeout(waitT);
      real(still, true); if (latest) real(latest, true);
      ready = true;
    };
    build(
      (s) => { still = s; memo = { at: Date.now(), still: s }; if (cheap) show(null); else waitT = setTimeout(() => show(null), 45e3); },
      (fr) => { const latest = fr[fr.length - 1]; if (memo) memo.latest = latest;
                if (ready) { if (!gone) real(latest, true); } else show(latest); },
      cheap,
    ).then(() => show(null)).catch(() => { show(null); console.warn("The satellite clouds didn't load (NASA GIBS)."); });
  }
  let shown = true;
  return {
    // turning the clouds off only hides them: the sky keeps moving underneath, so turning them back on shows the
    // same weather, carried on by the winds, not a fresh start from the saved satellite pictures
    setShown(on) { shown = !!on; if (!shown) clouds.visible = false; },
    // for checking that the sky moves: weather-seconds so far, and one row of cloud at a latitude
    peek(lat = 40) {
      const y = Math.round((lat + 90) / 180 * (CH - 1)), row = new Float32Array(CW * 4);
      renderer.readRenderTargetPixels(pair[0], 0, y, CW, 1, row);
      return { time, ready, pull, row: Array.from({ length: CW }, (_, i) => row[i * 4]) };
    },
    update(dt, alt) {
      if (!ready) return;
      acc += dt;
      if (acc >= 1 / STEP_HZ || pull === 1) {
        const sdt = acc; acc = 0;
        time += sdt * SIM;
        // while a real picture is arriving, the sky is held to it (fully for a fresh one, a soft 2.5 s blend otherwise)
        const nudge = pull >= 1 && pull <= 1.0001 ? 1 : pull > 0 ? Math.min(1, sdt / pull * 1.5) : 0;
        if (pull === 1) pull = 0.0001; else if (pull > 0) pull = Math.max(0, pull - sdt);
        step(sdt * SIM, nudge, time);
      }
      mat.uniforms.cloud.value = pair[0].texture; mat.uniforms.time.value += dt; mat.uniforms.lag.value = acc * SIM;
      fade = shown ? Math.min(1, fade + dt * 1.5) : 0;
      mat.uniforms.opacity.value = fade * Math.max(0, Math.min(1, (alt - 0.04) / 0.35));   // clouds part as you zoom down to the streets
      clouds.visible = mat.uniforms.opacity.value > 0.01;
    },
    dispose() {
      gone = true; clearInterval(windTimer); clearInterval(skyTimer); world.remove(clouds); clouds.geometry.dispose(); made.forEach((t) => t.dispose()); mat.dispose();
      pair.forEach((r) => r.dispose()); stepMat.dispose(); quad.geometry.dispose();
    },
  };
}
