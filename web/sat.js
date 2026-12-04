// The ground as it really looks, close up: satellite and aerial pictures laid over the shaped ground (dirt, rock,
// fields, rooftops), loaded around wherever you're looking, sharper the closer you get, and lit by the real sun.
//   * the United States: USGS Imagery Only (The National Map; NAIP aerial photos, about 1 m a pixel), public domain
//   * everywhere else: Sentinel-2 cloudless 2024 by EOX IT Services GmbH (about 10 m a pixel), CC BY-NC-SA 4.0
//     ("Sentinel-2 cloudless - https://s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2024)")
import * as THREE from "/vendor/three.min.js";
import { GLSL as TERRAIN_GLSL, U as TERRAIN } from "/terrain.js";
import { addNight, addSunlight } from "/sun.js";
import { inRing } from "/ringtest.js";

const D = Math.PI / 180;
const EOX = (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/${z}/${y}/${x}.jpg`;
const USGS = (z, x, y) => `https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/${z}/${y}/${x}`;
const EOX_MAX = 14, USGS_MAX = 16;
const RING = { medium: 2, high: 3, epic: 4 };              // tiles out from the middle one, each way
// each tile's grid, so it bends with the globe and the hills: at least twice as fine as the shaped ground under it
// (terrain.js), or the ground's ridges poke up through the picture as dark, shaded patches
const segFor = (z) => { const b = TERRAIN.tBox.value, n = TERRAIN.tN.value; return Math.max(16, Math.min(96, Math.ceil(2 * (1 / 2 ** z) / Math.max(1e-9, b.y / n)))); };
const latOfY = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / D;

// is a point in the United States (where the 1 m aerial pictures are)? From the site's own country outline.
let US = null;
fetch("/geo/countries_low.json").then((r) => r.json()).then((d) => {
  const f = d.f.find(([n]) => n === "840"); if (!f) return;
  US = f[1].map((flat) => { const o = new Float64Array(flat.length); let x = 0, y = 0; for (let i = 0; i < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; o[i] = x / d.q; o[i + 1] = y / d.q; } return o; });
}).catch(() => {});
const inUS = (lon, lat) => !!US && US.some((r) => inRing(lon, lat, r));

export function addSat(world, tier) {
  const ring = RING[tier];
  if (!ring) return { update() {}, dispose() {} };
  const group = new THREE.Group(); world.add(group);
  const loader = new THREE.TextureLoader().setCrossOrigin("anonymous");
  const texCache = new Map();                              // url -> { tex, state, used }
  const tiles = new Map();                                 // "z/x/y" -> mesh
  let inflight = 0, fade = 0;

  const mat = addSunlight(addNight(new THREE.MeshLambertMaterial({ transparent: true, opacity: 0, depthWrite: false,
    polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 })));
  // set each picture down on the shaped ground: the same height the roads and buildings use (terrain.js groundH)
  const lift = mat.onBeforeCompile;
  mat.onBeforeCompile = (sh, r) => {
    lift(sh, r);
    Object.assign(sh.uniforms, TERRAIN);
    sh.vertexShader = TERRAIN_GLSL + sh.vertexShader.replace("#include <project_vertex>", `{
    vec3 t = terrainAt(transformed); float w = tLift > 0.0 ? t.z : 0.0;
    float th = w > 0.0 ? groundH(t.xy) * tLift : 0.0;
    transformed = normalize(transformed) * mix(1.00002, GROUND + th + 0.000003, w);
  }
#include <project_vertex>`);
  };
  mat.customProgramCacheKey = () => "sat-ground";
  const mats = new Map();                                  // texture -> its own material (sharing the program)
  const matFor = (tex) => { let m = mats.get(tex); if (!m) { m = mat.clone(); m.onBeforeCompile = mat.onBeforeCompile; m.customProgramCacheKey = mat.customProgramCacheKey; m.map = tex; mats.set(tex, m); } return m; };

  function texture(url) {
    let c = texCache.get(url);
    if (!c) {
      c = { tex: null, state: "want", used: performance.now() }; texCache.set(url, c);
      if (texCache.size > 260) {                           // forget the pictures looked at longest ago
        const old = [...texCache.entries()].filter(([, v]) => v.state !== "loading").sort((a, b) => a[1].used - b[1].used).slice(0, 40);
        for (const [k, v] of old) { if (v.tex) { v.tex.dispose(); const m = mats.get(v.tex); if (m) { m.dispose(); mats.delete(v.tex); } } texCache.delete(k); }
      }
    }
    c.used = performance.now();
    if (c.state === "want" && inflight < 6) {
      c.state = "loading"; inflight++;
      loader.load(url, (t) => { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; c.tex = t; c.state = "ok"; inflight--; },
        undefined, () => { c.state = "bad"; inflight--; });
    }
    return c.state === "ok" ? c.tex : null;
  }

  function geometry(z, x, y, sub) {                       // sub: [u0, v0, size] of the picture this tile uses
    const SEG = segFor(z), n = 2 ** z, pos = new Float32Array((SEG + 1) ** 2 * 3), uv = new Float32Array((SEG + 1) ** 2 * 2), idx = [];
    for (let j = 0; j <= SEG; j++) for (let i = 0; i <= SEG; i++) {
      const lo = ((x + i / SEG) / n) * 360 - 180, la = latOfY((y + j / SEG) / n), k = j * (SEG + 1) + i;
      const phi = (lo + 180) * D, c = Math.cos(la * D);
      pos[k * 3] = -Math.cos(phi) * c; pos[k * 3 + 1] = Math.sin(la * D); pos[k * 3 + 2] = Math.sin(phi) * c;
      uv[k * 2] = sub[0] + sub[2] * (i / SEG); uv[k * 2 + 1] = 1 - (sub[1] + sub[2] * (j / SEG));
      if (i < SEG && j < SEG) idx.push(k, k + SEG + 1, k + 1, k + 1, k + SEG + 1, k + SEG + 2);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.BufferAttribute(uv, 2)); g.setIndex(idx);
    g.computeBoundingSphere();
    return g;
  }

  // the picture for a tile: aerial in the US, Sentinel-2 elsewhere; past a source's sharpest level, part of a coarser one
  function source(z, x, y) {
    const n = 2 ** z, lo = ((x + 0.5) / n) * 360 - 180, la = latOfY((y + 0.5) / n);
    const us = inUS(lo, la);
    const max = us ? USGS_MAX : EOX_MAX, zz = Math.min(z, max), dz = z - zz, s = 2 ** dz;
    const px = Math.floor(x / s), py = Math.floor(y / s);
    return { url: (us ? USGS : EOX)(zz, px, py), sub: [(x - px * s) / s, (y - py * s) / s, 1 / s] };
  }

  return {
    // zoom chosen so a picture's pixel is about a screen pixel; tiles out to `ring` around the middle of the view
    update(lon, lat, alt) {
      const want = Math.max(0, Math.min(1, (0.05 - alt) / 0.025));
      fade += (want - fade) * 0.15;
      group.visible = fade > 0.01;
      if (!group.visible) return;
      const mpp = Math.max(0.5, alt * 6371000 * 0.55 / 450);                     // metres a screen pixel covers, roughly (a picture pixel a little sharper)
      const z = Math.max(8, Math.min(17, Math.round(Math.log2(156543 * Math.cos(lat * D) / mpp))));
      const n = 2 ** z, cx = Math.floor(((lon + 180) / 360) * n);
      const cy = Math.floor((0.5 - Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, lat)) * D / 2)) / (2 * Math.PI)) * n);
      const keep = new Set();
      let made = 0;                                        // at most two new pieces of ground a frame (each is a fine grid), so zooming never stalls
      for (let dy = -ring; dy <= ring; dy++) for (let dx = -ring; dx <= ring; dx++) {
        const x = ((cx + dx) % n + n) % n, y = cy + dy;
        if (y < 0 || y >= n) continue;
        const key = `${z}/${x}/${y}`; keep.add(key);
        let m = tiles.get(key);
        const src = m ? m.userData.src : source(z, x, y);
        const tex = texture(src.url);
        if (!m && tex && made < 2) { made++; m = new THREE.Mesh(geometry(z, x, y, src.sub), matFor(tex)); m.userData.src = src; m.userData.noLift = true; m.userData.born = performance.now(); m.renderOrder = -3 + z / 100; tiles.set(key, m); group.add(m); }
        // the ground: under the dots, roads and lights; a sharper zoom lies over a coarser one and fades in on it
      }
      // a tile of the old zoom stays until its place is covered, so nothing flashes empty while the new ones load
      const covered = [...keep].every((k) => tiles.has(k));
      for (const [k, m] of tiles) if (!keep.has(k) && (covered || tiles.size > (2 * ring + 1) ** 2 * 3)) { group.remove(m); m.geometry.dispose(); tiles.delete(k); }
      const now = performance.now();
      const op = new Map();                                // tiles sharing one picture share a material: the oldest decides
      for (const t of tiles.values()) op.set(t.material, Math.max(op.get(t.material) || 0, Math.min(1, (now - (t.userData.born || 0)) / 300)));
      for (const [m, k] of op) m.opacity = fade * k;
    },
    dispose() {
      world.remove(group);
      for (const m of tiles.values()) m.geometry.dispose();
      for (const c of texCache.values()) if (c.tex) c.tex.dispose();
      for (const m of mats.values()) m.dispose(); mat.dispose();
    },
  };
}
