// Urban sprawl and new settlements (Dec 20, 2026), shared by the daytime ground (land.js) and the night lights (lights.js).
// A picture of the planet, 2048 x 1024, north at the top:
//   red:   room to spread: today's real night lights (above the picture's faint background), blurred about 80 km, so
//          cities grow outward into the countryside around them, not only brighter where they already are
//   green: land (the countries' map), so cities don't spread onto the sea
//   blue:  the simulated world's new cities and floating ocean cities (their building projects), finished ones in full,
//          ones being built at half
// How far a country's cities have spread comes from its economy's growth since the start (the same glow as the night
// lights, see world_engine.py's glow), a little patchy, as real sprawl is. A game rule for the picture, not measured.
import * as THREE from "/vendor/three.min.js";
import { countryIds } from "/lights.js";

const SW = 2048, SH = 1024;
const LIGHTS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0"
  + "&LAYERS=VIIRS_Black_Marble&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=2048&HEIGHT=1024&FORMAT=image/jpeg&TIME=2016-01-01";
const DISC = { newcity: 1.6, seacity: 0.7 };      // radius in pixels (about 20 km each): a new city, a floating one

const cv = document.createElement("canvas"); cv.width = SW; cv.height = SH;
const cx = cv.getContext("2d", { willReadFrequently: true });
export const sprawlTex = new THREE.CanvasTexture(cv);
sprawlTex.colorSpace = THREE.NoColorSpace; sprawlTex.minFilter = sprawlTex.magFilter = THREE.LinearFilter; sprawlTex.generateMipmaps = false;
let base = null, projects = null, started = false;

function img(url, tries = 0) {
  return new Promise((ok) => {
    const i = new Image(); i.crossOrigin = "anonymous";
    i.onload = () => ok(i);
    i.onerror = () => (tries < 3 ? setTimeout(() => img(url, tries + 1).then(ok), 5000 * (tries + 1)) : ok(null));
    i.src = url;
  });
}

async function build() {
  const [pic, ids] = await Promise.all([img(LIGHTS), countryIds()]);
  if (!pic || !ids) return;
  const a = document.createElement("canvas"); a.width = SW; a.height = SH;
  const ax = a.getContext("2d", { willReadFrequently: true }); ax.drawImage(pic, 0, 0, SW, SH);
  const d = ax.getImageData(0, 0, SW, SH), p = d.data;
  for (let i = 0; i < p.length; i += 4) {                   // light above the bare-land background (about 0.18)
    const e = Math.max(0, p[i] - 46) * 255 / 209;
    p[i] = p[i + 1] = p[i + 2] = e;
  }
  ax.putImageData(d, 0, 0);
  const b = document.createElement("canvas"); b.width = SW; b.height = SH;
  const bx = b.getContext("2d", { willReadFrequently: true });
  bx.filter = "blur(4px)"; bx.drawImage(a, 0, 0); bx.filter = "none";
  const bl = bx.getImageData(0, 0, SW, SH).data, I = ids.idx;
  base = new ImageData(SW, SH);
  const o = base.data;
  for (let i = 0, q = 0; i < I.length; i++, q += 4) {
    o[q] = Math.min(255, bl[q] * 3); o[q + 1] = I[i] ? 255 : 0; o[q + 2] = 0; o[q + 3] = 255;
  }
  paint();
}

function paint() {
  if (!base) return;
  cx.putImageData(base, 0, 0);
  if (projects) {
    cx.globalCompositeOperation = "lighter";
    for (const [kind, , a, , state] of projects) {
      const r = DISC[kind]; if (!r || !a) continue;
      const x = (a[1] + 180) / 360 * SW, y = (90 - a[0]) / 180 * SH;
      cx.fillStyle = `rgba(0,0,${state ? 255 : 128},1)`;
      cx.beginPath(); cx.arc(x, y, r, 0, 2 * Math.PI); cx.fill();
    }
    cx.globalCompositeOperation = "source-over";
  }
  sprawlTex.needsUpdate = true;
}

// the projects from the world's globe data ([kind, name, a, b, state, num, via]); starts the map the first time
export function setSprawlProjects(list) {
  projects = list || null;
  if (!started) { started = true; build(); } else paint();
}

// GLSL: how built-up a place is from sprawl (0-1), given the country's growth g since the start (1 = none), and how
// much of a new or floating city stands there (0-1). Both need uSprawl.
export const SPRAWL_GLSL = `
uniform sampler2D uSprawl;
float sprawlNoise(vec2 p) {
  vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float a = fract(sin(dot(i, vec2(127.1, 311.7))) * 43758.5453), b = fract(sin(dot(i + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
  float c = fract(sin(dot(i + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453), d = fract(sin(dot(i + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
float sprawlNoiseAt(vec2 q) { return 0.6 * sprawlNoise(q * vec2(2600.0, 1300.0)) + 0.4 * sprawlNoise(q * vec2(9000.0, 4500.0)); }
float sprawlAt(vec2 q, float g) {
  vec3 s = texture2D(uSprawl, q).rgb;
  float grow = max(0.0, sqrt(min(g, 16.0)) - 1.0);           // nothing until the economy has grown; at most 3 (at 16x)
  // patches, not a sheet: solid near big cities, scattered towns at the edges, countryside left between
  return smoothstep(0.62, 0.72, s.r * grow * 0.5 + sprawlNoiseAt(q) * 0.5) * smoothstep(0.6, 0.95, s.g);
}
float builtAt(vec2 q) { return texture2D(uSprawl, q).b; }
`;
