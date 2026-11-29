// Real clouds (off until you tick "Real clouds"), from NASA's satellite imagery (GIBS), seen in infrared so they show
// day and night and over the poles. The first picture is yesterday's, from the polar-orbiting VIIRS (NOAA-20); a few
// seconds later the weather satellites' latest hour (GOES-East, GOES-West, Himawari) fades in over the Americas, the
// Pacific, Asia and Australia. From there the clouds travel on the real winds about 3 km up (the forecast for this
// hour, from Open-Meteo, fetched by the coordinator a few times a day): each cloud follows the wind's path, curving
// round lows and highs, so storms turn the way they really are turning. Twenty minutes of weather pass each second.
// It starts as the real sky and then moves like it; it isn't a forecast, and it isn't the simulated world's weather.
import * as THREE from "/vendor/three.min.js";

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
  // still: VIIRS night, then day where night has nothing
  const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const pol = await Promise.all(POLAR.map((l) => pixels(l, day).catch(() => null)));
  const still = new Float32Array(W * H).fill(-1);
  for (const p of pol) {
    if (!p) continue;
    for (let i = 0; i < W * H; i++) if (still[i] < 0) still[i] = polarCloud(p, i * 4);
  }
  onStill(still);
  if (cheap) return;                                     // phones keep to the one picture
  // moving: the geostationary satellites, hourly, ending a few hours ago (their pictures take a while to arrive)
  const end = new Date(Date.now() - 3 * 3600e3); end.setUTCMinutes(0, 0, 0);
  const times = Array.from({ length: HOURS }, (_, h) => new Date(end - (HOURS - 1 - h) * 3600e3).toISOString().replace(".000", ""));
  const frames = [];
  for (const t of times) {
    const got = await Promise.all(GEO.map(([l]) => pixels(l, t).catch(() => null)));
    if (got.every((g) => !g)) continue;
    const f = Float32Array.from(still);
    for (let j = 0; j < H; j++) {
      const lat = (90 - (j + 0.5) / H * 180) * Math.PI / 180;
      for (let i = 0; i < W; i++) {
        const lon = ((i + 0.5) / W * 360 - 180) * Math.PI / 180, n = j * W + i;
        let sum = 0, wsum = 0;
        got.forEach((g, s) => {
          if (!g) return;
          const v = geoCloud(g, n * 4); if (v < 0) return;
          // how far from the point beneath the satellite: full weight within 55°, none by 72°, blending into the still
          const ang = Math.acos(Math.cos(lat) * Math.cos(lon - GEO[s][1] * Math.PI / 180)) * 180 / Math.PI;
          const w = Math.max(0, Math.min(1, (72 - ang) / 17)); sum += v * w; wsum += w;
        });
        if (wsum > 0) { const w = Math.min(1, wsum), base = Math.max(0, still[n]); f[n] = base * (1 - w) + (sum / wsum) * w; }
      }
    }
    frames.push(f);
  }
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

// The sky moving on: the clouds are really carried. A small map records, for every point, how far its air has come
// since the sky was last reset; each frame that map is itself carried one step along the wind, and the cloud picture
// is drawn through it, so clouds travel on and stay sharp. Winds this hour don't change while you watch, so after a
// while clouds pile up and stretch; every RESET seconds a fresh sky (from the same real pictures) quietly fades in.
const MAXW = 45;                                         // m/s the wind texture can hold
const SIM = 1200;                                        // seconds of weather a second (twenty minutes)
const RESET = 50, BLEND = 5;                             // a fresh sky every 50 s (about 17 hours of weather), faded in over 5 s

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

const FLOW = `
uniform sampler2D wind; uniform vec4 grid;            // lat0, lat1, nlon, nlat
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1.0,0.0)), f.x), mix(hash(i+vec2(0.0,1.0)), hash(i+vec2(1.0,1.0)), f.x), f.y); }
float fbm(vec2 p){ float t = 0.0, a = 0.5; for (int k = 0; k < 4; k++){ t += a*vnoise(p); p *= 2.03; a *= 0.5; } return t; }
vec2 windAt(vec2 uv){                                   // m/s east and north
  float lat = (uv.y - 0.5) * 180.0;
  float ty = (clamp(lat, grid.x, grid.y) - grid.x) / (grid.y - grid.x) * (grid.w - 1.0) / grid.w + 0.5 / grid.w;
  vec2 w = (texture2D(wind, vec2(uv.x + 0.5 / grid.z, ty)).rg * 2.0 - 1.0) * ${MAXW.toFixed(1)};
  return w * smoothstep(89.0, 76.0, abs(lat));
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

// one step of carrying the "how far has this air come" map (an offset in uv, so it wraps round the world cleanly)
const STEP_FRAG = `
uniform sampler2D offs; uniform float secs;
varying vec2 vUv;
void main(){
  vec2 p = back(vUv, secs);                              // where this air was a moment ago
  vec2 from = p + texture2D(offs, vec2(fract(p.x), clamp(p.y, 0.0, 1.0))).rg;
  vec2 o = from - vUv; o.x -= floor(o.x + 0.5);          // the shorter way round
  gl_FragColor = vec4(o, 0.0, 1.0);
}`;

let memo = null;

export function addWeather(world, cheap, renderer) {
  const blank = texture(new Float32Array(W * H));
  const usual = windTexture(72, 31, (i, j) => usualWind(-75 + j * 5));
  const shared = { wind: { value: usual }, grid: { value: new THREE.Vector4(-75, 75, 72, 31) } };
  // the offset maps: two ping-pong pairs (the sky now, and a fresh one fading in)
  const OW = cheap ? 256 : 512, OH = OW / 2;
  // full floats where the card can draw and smooth them (small steps add up exactly); half floats otherwise
  const ext = renderer.extensions, full = ext.has("EXT_color_buffer_float") && ext.has("OES_texture_float_linear");
  const rt = () => new THREE.WebGLRenderTarget(OW, OH, { type: full ? THREE.FloatType : THREE.HalfFloatType, format: THREE.RGBAFormat,
    wrapS: THREE.RepeatWrapping, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: false });
  const sky = [[rt(), rt()], [rt(), rt()]];
  const quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1), quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2));
  const quadScene = new THREE.Scene(); quadScene.add(quad);
  const stepMat = new THREE.ShaderMaterial({
    uniforms: { ...shared, offs: { value: null }, secs: { value: 0 } },
    vertexShader: "varying vec2 vUv; void main(){ vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: "#define STEPS 2\n" + FLOW + STEP_FRAG, depthTest: false, depthWrite: false,
  });
  const zeroMat = new THREE.ShaderMaterial({ vertexShader: "void main(){ gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: "void main(){ gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0); }", depthTest: false, depthWrite: false });
  const pass = (m, target) => { const prev = renderer.getRenderTarget(); quad.material = m; renderer.setRenderTarget(target); renderer.render(quadScene, quadCam); renderer.setRenderTarget(prev); };
  const clear = (pair) => { pass(zeroMat, pair[0]); pass(zeroMat, pair[1]); };
  const advance = (pair, secs) => { stepMat.uniforms.offs.value = pair[0].texture; stepMat.uniforms.secs.value = secs; pass(stepMat, pair[1]); pair.reverse(); };
  clear(sky[0]); clear(sky[1]);

  const mat = new THREE.ShaderMaterial({
    uniforms: { ...shared, map: { value: blank }, prev: { value: blank }, swap: { value: 1 }, time: { value: 0 }, opacity: { value: 0 },
      offA: { value: sky[0][0].texture }, offB: { value: sky[1][0].texture }, fresh: { value: 0 } },
    transparent: true, depthWrite: false,
    vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv; varying vec3 vV; void main(){ vUv = uv; vV = normalize(normalMatrix * normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
    fragmentShader: "#include <logdepthbuf_pars_fragment>\n#define STEPS 1\nuniform sampler2D map; uniform sampler2D prev; uniform float swap; uniform float time; uniform float opacity;\nuniform sampler2D offA; uniform sampler2D offB; uniform float fresh; varying vec3 vV;\nvarying vec2 vUv;\n" + FLOW.replace("varying vec2 vUv;", "") + `
vec4 pic(vec2 uv){ return mix(texture2D(prev, uv), texture2D(map, uv), swap); }
void main(){
#include <logdepthbuf_fragment>
  vec4 a = pic(vUv + texture2D(offA, vUv).rg), b = pic(vUv + texture2D(offB, vUv).rg);
  vec4 c = mix(a, b, fresh);
  // clouds slowly build and thin as they travel
  float grow = 0.88 + 0.24 * vnoise(vec2(vUv.x*40.0, vUv.y*20.0) + vec2(time*0.03, -time*0.02));
  float edge = 0.75 + 0.25 * clamp(normalize(vV).z, 0.0, 1.0);
  gl_FragColor = vec4(c.rgb * edge, clamp(c.a * grow, 0.0, 1.0) * opacity);
}`,
  });
  // the pictures are centred on 0° longitude, the same as the globe's own texture
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.01, cheap ? 64 : 128, cheap ? 32 : 64), mat);
  clouds.renderOrder = 5; clouds.visible = false;
  world.add(clouds);
  let gone = false, fade = 0, ready = false, age = 0, cur = 0;
  const made = [blank, usual];
  const show = (t, first) => {                          // a newer picture fades in over a couple of seconds
    made.push(t);
    mat.uniforms.prev.value = first ? t : mat.uniforms.map.value; mat.uniforms.map.value = t; mat.uniforms.swap.value = first ? 1 : 0;
  };
  const loadWind = () => realWind().then((w) => {
    if (!w || gone) { if (w) w.tex.dispose(); return; }
    made.push(w.tex); shared.wind.value = w.tex; shared.grid.value.set(w.lat0, w.lat1, w.nlon, w.nlat);
  }).catch(() => {});
  loadWind(); const windTimer = setInterval(loadWind, 30 * 60e3);   // a new hour's winds every half hour
  // the pictures are kept for half an hour, so changing the graphics quality doesn't download them again
  const fresh = memo && Date.now() - memo.at < 30 * 60e3;
  if (fresh && memo.still) { show(texture(memo.still), true); ready = true; if (memo.latest && !cheap) show(texture(memo.latest), false); mat.uniforms.swap.value = 1; }
  else build(
    (still) => { memo = { at: Date.now(), still }; if (gone) return; show(texture(still), true); ready = true; },
    (fr) => { if (memo) memo.latest = fr[fr.length - 1]; if (gone) return; show(texture(fr[fr.length - 1]), false); },
    cheap,
  ).catch(() => console.warn("The satellite clouds didn't load (NASA GIBS)."));
  return {
    update(dt, alt) {
      if (!ready) return;
      const secs = dt * SIM;
      mat.uniforms.time.value += dt; age += dt;
      advance(sky[cur], secs);
      if (age > RESET) {                                  // a fresh sky fades in, then takes over
        if (age - dt <= RESET) clear(sky[1 - cur]);
        advance(sky[1 - cur], secs);
        const f = Math.min(1, (age - RESET) / BLEND);
        if (f >= 1) { cur = 1 - cur; age = 0; }
        mat.uniforms.fresh.value = f >= 1 ? 0 : f;
      } else mat.uniforms.fresh.value = 0;
      mat.uniforms.offA.value = sky[cur][0].texture; mat.uniforms.offB.value = sky[1 - cur][0].texture;
      mat.uniforms.swap.value = Math.min(1, mat.uniforms.swap.value + dt / 2.5);
      fade = Math.min(1, fade + dt * 1.5);
      mat.uniforms.opacity.value = fade * Math.max(0, Math.min(1, (alt - 0.04) / 0.35));   // clouds part as you zoom down to the streets
      clouds.visible = mat.uniforms.opacity.value > 0.01;
    },
    dispose() {
      gone = true; clearInterval(windTimer); world.remove(clouds); clouds.geometry.dispose(); made.forEach((t) => t.dispose()); mat.dispose();
      sky.flat().forEach((r) => r.dispose()); stepMat.dispose(); zeroMat.dispose(); quad.geometry.dispose();
    },
  };
}
