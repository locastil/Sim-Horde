// Real clouds (full screen only, off until you tick it), from NASA's satellite imagery (GIBS), seen in infrared so
// they show day and night and over the poles. The first picture is yesterday's, from the polar-orbiting VIIRS
// (NOAA-20); a few seconds later the weather satellites' latest hour (GOES-East, GOES-West, Himawari) fades in over
// the Americas, the Pacific, Asia and Australia. From there the sky moves on by itself: the clouds drift with the
// world's prevailing winds (easterly trades near the equator, westerlies in the middle latitudes, easterlies again
// round the poles), swirl in slow eddies, and thicken and thin as they go. So it starts as the real sky and then
// evolves like one; it isn't a forecast, and it isn't the simulated world's weather yet.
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

export async function build(onStill, onFrames) {
  // still: VIIRS night, then day where night has nothing
  const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const pol = await Promise.all(POLAR.map((l) => pixels(l, day).catch(() => null)));
  const still = new Float32Array(W * H).fill(-1);
  for (const p of pol) {
    if (!p) continue;
    for (let i = 0; i < W * H; i++) if (still[i] < 0) still[i] = polarCloud(p, i * 4);
  }
  onStill(still);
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

// The sky moving on: each cloud is carried by a wind field, read from the picture a little "upwind" of where it
// ends up. Carrying a picture too far smears it, so two copies run half a cycle apart and take turns, each fading
// out before it has drifted far (a "flow map"); the eye sees one steady drift, never a jump.
const FLOW = `
float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vnoise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f*f*(3.0-2.0*f);
  return mix(mix(hash(i), hash(i+vec2(1.0,0.0)), f.x), mix(hash(i+vec2(0.0,1.0)), hash(i+vec2(1.0,1.0)), f.x), f.y); }
float fbm(vec2 p){ float t = 0.0, a = 0.5; for (int k = 0; k < 4; k++){ t += a*vnoise(p); p *= 2.03; a *= 0.5; } return t; }
// wind, in degrees a "step": east-west by latitude, plus slow eddies (the curl of a drifting noise field)
vec2 wind(vec2 uv, float t){
  float lat = (uv.y - 0.5) * 180.0, al = abs(lat);
  float u = -0.7*exp(-lat*lat/300.0) + 1.0*exp(-(al-45.0)*(al-45.0)/260.0) - 0.35*exp(-(al-75.0)*(al-75.0)/90.0);
  vec2 q = vec2(uv.x*24.0, uv.y*12.0) + vec2(t*0.05, 0.0); float e = 0.02;
  float n0 = fbm(q), nx = fbm(q + vec2(e, 0.0)), ny = fbm(q + vec2(0.0, e));
  vec2 curl = vec2(ny - n0, -(nx - n0)) / e;
  float polar = smoothstep(88.0, 70.0, al);
  return (vec2(u, 0.0) + curl * 0.35) * polar;
}
vec2 toUv(vec2 deg, float y){ float c = max(0.25, cos((y - 0.5) * 3.14159)); return vec2(deg.x / 360.0 / c, deg.y / 180.0); }
`;

export function addWeather(world) {
  const blank = texture(new Float32Array(W * H));
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: blank }, prev: { value: blank }, swap: { value: 1 }, time: { value: 0 }, opacity: { value: 0 } },
    transparent: true, depthWrite: false,
    vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv; varying vec3 vV; void main(){ vUv = uv; vV = normalize(normalMatrix * normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
    fragmentShader: "#include <logdepthbuf_pars_fragment>\nuniform sampler2D map; uniform sampler2D prev; uniform float swap; uniform float time; uniform float opacity; varying vec2 vUv; varying vec3 vV;\n" + FLOW + `
vec4 sky(sampler2D tex, vec2 uv){
  const float CYCLE = 24.0, REACH = 5.0;               // seconds a copy lives; how many degrees it may drift
  float p0 = fract(time / CYCLE), p1 = fract(time / CYCLE + 0.5);
  vec2 w = wind(uv, time);
  vec4 a = texture2D(tex, uv - toUv(w * REACH * p0, uv.y));
  vec4 b = texture2D(tex, uv - toUv(w * REACH * p1, uv.y));
  return mix(a, b, abs(1.0 - 2.0 * p0));
}
void main(){
#include <logdepthbuf_fragment>
  vec4 c = mix(sky(prev, vUv), sky(map, vUv), swap);
  // clouds slowly build and thin as they travel
  float grow = 0.8 + 0.4 * fbm(vec2(vUv.x*40.0, vUv.y*20.0) + vec2(time*0.03, -time*0.02));
  float edge = 0.75 + 0.25 * clamp(normalize(vV).z, 0.0, 1.0);
  gl_FragColor = vec4(c.rgb * edge, clamp(c.a * grow, 0.0, 1.0) * opacity);
}`,
  });
  // the pictures are centred on 0° longitude, the same as the globe's own texture
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.01, 128, 64), mat);
  clouds.renderOrder = 5; clouds.visible = false;
  world.add(clouds);
  let gone = false, fade = 0, ready = false;
  const made = [blank];
  const show = (t, first) => {                          // a newer picture fades in over a couple of seconds
    made.push(t);
    mat.uniforms.prev.value = first ? t : mat.uniforms.map.value; mat.uniforms.map.value = t; mat.uniforms.swap.value = first ? 1 : 0;
  };
  build(
    (still) => { if (gone) return; show(texture(still), true); ready = true; },
    (fr) => { if (gone) return; show(texture(fr[fr.length - 1]), false); },
  ).catch(() => console.warn("The satellite clouds didn't load (NASA GIBS)."));
  return {
    update(dt, alt) {
      if (!ready) return;
      mat.uniforms.time.value += dt;
      mat.uniforms.swap.value = Math.min(1, mat.uniforms.swap.value + dt / 2.5);
      fade = Math.min(1, fade + dt * 1.5);
      mat.uniforms.opacity.value = fade * Math.max(0, Math.min(1, (alt - 0.04) / 0.35));   // clouds part as you zoom down to the streets
      clouds.visible = mat.uniforms.opacity.value > 0.01;
    },
    dispose() { gone = true; world.remove(clouds); clouds.geometry.dispose(); made.forEach((t) => t.dispose()); mat.dispose(); },
  };
}
