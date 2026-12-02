// Mountains you can see rise as you zoom in: the ground near the middle of the view is lifted by its real height,
// from the AWS Open Data terrain tiles (Mapzen Terrarium: SRTM, GMTED, ETOPO1), twice as tall as life so they read
// at globe scale, and shaded by the slope of the land. Far out the globe stays a smooth ball. Everything drawn on
// the ground (city lights, roads, cars, people, borders) is lifted by the same heights, so it stays on the land
// instead of disappearing into the hills. The sea floor stays flat (the sea covers it).
import * as THREE from "/vendor/three.min.js";
import { addNight, addSunlight, SUN_LOCAL_GLSL } from "/sun.js";

const D = Math.PI / 180, TILE = 256, SRC = "https://s3.amazonaws.com/elevation-tiles-prod/terrarium/";
const EXAG = 2.0, R_EARTH = 6371000, GROUND_R = 1.000012;   // the shaped ground's base radius (GROUND in the shaders)
const START = 0.25, FULL = 0.12;                    // camera heights (earth radius = 1): starts rising, fully risen
const SIZE = { low: 0, medium: 6, high: 8, epic: 8 }, GRIDN = { medium: 160, high: 256, epic: 320 };

// shared by every lifted material: the height field, where it lies (in web-mercator units 0..1) and how much it lifts
export const U = { tH: { value: null }, tBox: { value: new THREE.Vector4(0, 1, 0, 1) }, tLift: { value: 0 }, tN: { value: 160 } };

// the same lookup in every shader: height in globe radii at a point on the ground (0 outside the field), and where
// it was read (xy) and how far inside the field (z: fades to 0 at the edges so there's no step)
export const GLSL = `
uniform sampler2D tH; uniform vec4 tBox; uniform float tLift; uniform float tN;
const float GROUND = 1.000012;
// the height of the ground as it's actually drawn: the shaped ground is a grid of triangles (tN a side), and a
// triangle spanning a valley sits above the valley floor; things on the ground (roads, people, buildings) sit on
// that same triangle, or the valleys, where the towns are, would bury them
float groundH(vec2 uv) {
  vec2 g = uv * tN, i = floor(g), f = g - i;
  float h00 = max(texture2D(tH, i / tN).r, 0.0), h10 = max(texture2D(tH, (i + vec2(1.0, 0.0)) / tN).r, 0.0);
  float h01 = max(texture2D(tH, (i + vec2(0.0, 1.0)) / tN).r, 0.0), h11 = max(texture2D(tH, (i + vec2(1.0, 1.0)) / tN).r, 0.0);
  return f.x + f.y < 1.0 ? h00 + f.x * (h10 - h00) + f.y * (h01 - h00) : h11 + (1.0 - f.x) * (h01 - h11) + (1.0 - f.y) * (h10 - h11);
}
vec3 terrainAt(vec3 p) {
  vec3 n = normalize(p);
  float lat = asin(clamp(n.y, -1.0, 1.0));
  float mx = atan(n.z, -n.x) / 6.28318531;                       // the globe's longitude + 180, as 0..1
  mx -= floor(mx);
  float my = 0.5 - log(tan(0.78539816 + clamp(lat, -1.48, 1.48) * 0.5)) / 6.28318531;
  float dx = mx - tBox.x; dx -= floor(dx);
  vec2 uv = vec2(dx / tBox.y, (my - tBox.z) / tBox.w);
  if (uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) return vec3(0.0);
  return vec3(uv, smoothstep(0.0, 0.1, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y))));
}
float terrainH(vec3 p) {
  if (tLift <= 0.0) return 0.0;
  vec3 t = terrainAt(p);
  if (t.z <= 0.0) return 0.0;
  return max(texture2D(tH, t.xy).r, 0.0) * tLift * t.z;
}
`;

// lift anything drawn on the ground by the height under it (plus a hair, so it sits on the surface, not in it)
export function addLift(m) {
  if (!m || m.userData.lift) return;
  m.userData.lift = true;
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey && m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : null;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(m, sh, r);
    Object.assign(sh.uniforms, U);
    // just before the position is projected, so whatever else moved it first (people going to work) is lifted too.
    // Over the shaped ground, anything drawn on the surface (roads, people, cars, borders: a few hundred metres up, to
    // clear the plain ball's flat faces) is set down onto the ground itself, a few metres up; what flies stays up.
    sh.vertexShader = GLSL + sh.vertexShader.replace("#include <project_vertex>", `{
    vec3 t = terrainAt(transformed); float w = tLift > 0.0 ? t.z : 0.0, r = length(transformed);
    float th = w > 0.0 ? groundH(t.xy) * tLift : 0.0;
    if (w > 0.0 && r < 1.0002) transformed *= mix(r, GROUND + th + 0.000005, w) / r;
    else if (w > 0.0) transformed *= (r + th * w) / r;
  }
#include <project_vertex>`);
  };
  m.customProgramCacheKey = () => (key ? key() : "") + "|lift";
  m.needsUpdate = true;
}

// mercator <-> degrees
const mercY = (lat) => 0.5 - Math.log(Math.tan(Math.PI / 4 + Math.max(-85, Math.min(85, lat)) * D / 2)) / (2 * Math.PI);
const latOfY = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) / D;

const cache = new Map();                              // "z/x/y" -> Float32Array heights (or a promise)
function tile(z, x, y) {
  const k = `${z}/${x}/${y}`;
  if (cache.has(k)) return cache.get(k);
  const p = new Promise((ok) => {
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => {
      const c = document.createElement("canvas"); c.width = c.height = TILE;
      const x2 = c.getContext("2d", { willReadFrequently: true }); x2.drawImage(im, 0, 0);
      const d = x2.getImageData(0, 0, TILE, TILE).data, h = new Float32Array(TILE * TILE);
      for (let i = 0; i < h.length; i++) h[i] = d[i * 4] * 256 + d[i * 4 + 1] + d[i * 4 + 2] / 256 - 32768;
      cache.set(k, h); ok(h);
    };
    im.onerror = () => { cache.delete(k); ok(null); };
    im.src = `${SRC}${z}/${x}/${y}.png`;
  });
  cache.set(k, p);
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return p;
}

// the lifted height (globe radii) under a point, for things drawn outside the shaders (place and street names)
let CURRENT = null;
// the radius a thing drawn on the surface at radius r0 sits at (the same as the shaders do)
export function surfaceR(lon, lat, r0) {
  if (!CURRENT || U.tLift.value <= 0) return r0;
  const [h, w] = CURRENT.at(lon, lat);
  return w > 0 ? r0 + ((GROUND_R + h + 0.000005) - r0) * w : r0;
}

export function addTerrain(world, earth, tier, renderer) {
  const n = SIZE[tier] || 0;
  const none = { update() {}, heightAt: () => 0, lift: () => 0, scan() {}, dispose() {} };
  if (!n) return none;
  // full-precision heights straight from the tiles where the graphics card can blend them (most computers): no
  // conversion on every load, which stalled the page; otherwise half-precision, converted
  const floats = !!(renderer && renderer.extensions && renderer.extensions.has("OES_texture_float_linear"));
  const W = n * TILE, field = new Float32Array(W * W), half = floats ? null : new Uint16Array(W * W);
  const tex = floats ? new THREE.DataTexture(field, W, W, THREE.RedFormat, THREE.FloatType) : new THREE.DataTexture(half, W, W, THREE.RedFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  U.tH.value = tex; U.tLift.value = 0;
  let box = null, want = null, busy = false, settle = 0, mesh = null, cpu = null;

  // the ground itself, over the field: the globe's own picture, lifted and shaded by the slope
  const mat = new THREE.MeshLambertMaterial({ map: earth.material.map });
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U, { tMpt: { value: new THREE.Vector2(1, 1) } });
    mat.userData.sh = sh;
    sh.vertexShader = GLSL + "varying vec3 vT;\n" + sh.vertexShader.replace("#include <begin_vertex>",
      "#include <begin_vertex>\n  vT = terrainAt(transformed); if (tLift <= 0.0) vT.z = 0.0;\n  transformed += normalize(transformed) * terrainH(transformed);");
    sh.fragmentShader = "uniform sampler2D tH; uniform vec2 tMpt; varying vec3 vT;\n" + sh.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
  if (vT.z > 0.0) {
    vec2 e = vec2(1.0) / vec2(textureSize(tH, 0));
    float hl = max(texture2D(tH, vT.xy - vec2(e.x, 0.0)).r, 0.0), hr = max(texture2D(tH, vT.xy + vec2(e.x, 0.0)).r, 0.0);
    float hn = max(texture2D(tH, vT.xy - vec2(0.0, e.y)).r, 0.0), hs = max(texture2D(tH, vT.xy + vec2(0.0, e.y)).r, 0.0);
    vec3 nrm = normalize(vec3(-(hr - hl) / (2.0 * tMpt.x) * 3.0, -(hn - hs) / (2.0 * tMpt.y) * 3.0, 1.0));
    vec3 Ls = sunLocal(vSunP);                                         // the real sun, from where it is right now (sun.js)
    vec3 L = normalize(vec3(Ls.xy, max(Ls.z, 0.06)));
    float s = dot(nrm, L) / L.z;
    diffuseColor.rgb *= mix(1.0, clamp(mix(1.0, s, 0.85 * vT.z), 0.3, 1.6), smoothstep(-0.03, 0.1, Ls.z));
  }`);
  };
  addNight(mat);                                            // the night side darkens the mountains too (sun.js)
  addSunlight(mat);                                         // and the time of day: golden at sunrise and sunset

  mat.customProgramCacheKey = () => "terrain-ground";

  function buildMesh(b) {
    const N = GRIDN[tier] || 160; U.tN.value = N;
    const pos = new Float32Array((N + 1) * (N + 1) * 3), uv = new Float32Array((N + 1) * (N + 1) * 2), idx = [];
    for (let j = 0; j <= N; j++) {
      const la = latOfY(b.y0 + b.h * j / N);
      for (let i = 0; i <= N; i++) {
        const lo = (b.x0 + b.w * i / N) * 360 - 180, phi = (lo + 180) * D, k = j * (N + 1) + i, r = GROUND_R;
        pos[k * 3] = -Math.cos(phi) * Math.cos(la * D) * r; pos[k * 3 + 1] = Math.sin(la * D) * r; pos[k * 3 + 2] = Math.sin(phi) * Math.cos(la * D) * r;
        uv[k * 2] = (((lo + 180) / 360) % 1 + 1) % 1; uv[k * 2 + 1] = (la + 90) / 180;
        if (i < N && j < N) idx.push(k, k + N + 1, k + 1, k + 1, k + N + 1, k + N + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.BufferAttribute(uv, 2));
    g.setIndex(idx); g.computeBoundingSphere();
    if (mesh) { world.remove(mesh); mesh.geometry.dispose(); }
    mesh = new THREE.Mesh(g, mat); mesh.userData.noLift = true; mesh.frustumCulled = false;
    world.add(mesh);
  }

  async function load(z, cx, cy) {
    busy = true;
    const T = 2 ** z, x0 = cx - Math.floor(n / 2), y0 = Math.max(0, Math.min(T - n, cy - Math.floor(n / 2)));
    const parts = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) parts.push(tile(z, ((x0 + i) % T + T) % T, y0 + j));
    const got = await Promise.all(parts);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const h = got[j * n + i];
      for (let r = 0; r < TILE; r++) {
        const o = (j * TILE + r) * W + i * TILE;
        if (h) field.set(h.subarray(r * TILE, r * TILE + TILE), o); else field.fill(0, o, o + TILE);
      }
    }
    if (half) for (let i = 0; i < field.length; i++) half[i] = THREE.DataUtils.toHalfFloat(field[i]);
    tex.needsUpdate = true;
    box = { z, cx, cy, x0: (((x0 / T) % 1) + 1) % 1, w: n / T, y0: y0 / T, h: n / T };
    U.tBox.value.set(box.x0, box.w, box.y0, box.h);
    cpu = { box, field };
    const sh = mat.userData.sh, latc = latOfY(box.y0 + box.h / 2);
    const mpt = new THREE.Vector2(2 * Math.PI * R_EARTH * Math.cos(latc * D) * box.w / W, 2 * Math.PI * R_EARTH * Math.cos(latc * D) * box.h / W);
    mat.userData.mpt = mpt; if (sh) sh.uniforms.tMpt.value.copy(mpt);
    buildMesh(box);
    busy = false;
  }

  const self = {
    // each frame: which tiles the view needs, and how far the ground has risen
    update(lon, lat, alt, now) {
      const rise = Math.max(0, Math.min(1, (START - alt) / (START - FULL)));
      U.tLift.value = rise * EXAG / R_EARTH * (box ? 1 : 0);
      if (mesh) mesh.visible = rise > 0;
      if (mat.userData.sh && mat.userData.mpt) mat.userData.sh.uniforms.tMpt.value.copy(mat.userData.mpt);
      if (rise <= 0 || busy) return;
      const z = Math.max(5, Math.min(12, Math.round(Math.log2(1 / Math.max(alt, 1e-4))) + 4));
      const T = 2 ** z, cx = Math.floor((lon + 180) / 360 * T), cy = Math.floor(mercY(lat) * T);
      const need = !box || box.z !== z || Math.min(Math.abs(cx - box.cx), T - Math.abs(cx - box.cx)) > 1 || Math.abs(cy - box.cy) > 1;
      if (!need) { want = null; return; }
      const k = `${z}/${cx}/${cy}`;
      if (want !== k) { want = k; settle = now + 350; return; }    // wait until the view settles a moment
      if (now >= settle) { want = null; load(z, cx, cy); }
    },
    // the lifted height (globe radii) under a point and how far inside the shaped ground it is (0 at the edge, 1 inside)
    at(lon, lat) {
      if (!cpu || U.tLift.value <= 0) return [0, 0];
      const b = cpu.box;
      let dx = ((lon + 180) / 360 - b.x0); dx -= Math.floor(dx);
      const u = dx / b.w, v = (mercY(lat) - b.y0) / b.h;
      if (u < 0 || u > 1 || v < 0 || v > 1) return [0, 0];
      const e = Math.min(u, 1 - u, v, 1 - v), x = Math.max(0, Math.min(1, e / 0.1)), w = x * x * (3 - 2 * x);
      // on the drawn triangles, the same as the shaders' groundH (labels sit where the ground is drawn)
      const N = U.tN.value, gx = u * N, gy = v * N, ix = Math.floor(gx), iy = Math.floor(gy), fx = gx - ix, fy = gy - iy;
      const H = (i, j) => Math.max(0, cpu.field[Math.min(W - 1, Math.floor(Math.min(1, j / N) * W)) * W + Math.min(W - 1, Math.floor(Math.min(1, i / N) * W))]);
      const h = fx + fy < 1 ? H(ix, iy) + fx * (H(ix + 1, iy) - H(ix, iy)) + fy * (H(ix, iy + 1) - H(ix, iy))
        : H(ix + 1, iy + 1) + (1 - fx) * (H(ix, iy + 1) - H(ix + 1, iy + 1)) + (1 - fy) * (H(ix + 1, iy) - H(ix + 1, iy + 1));
      return [h * U.tLift.value, w];
    },
    // the lifted height (globe radii) under a point, for keeping the camera above the hills
    heightAt(lon, lat) {
      if (!cpu || U.tLift.value <= 0) return 0;
      const b = cpu.box;
      let dx = ((lon + 180) / 360 - b.x0); dx -= Math.floor(dx);
      const u = dx / b.w, v = (mercY(lat) - b.y0) / b.h;
      if (u < 0 || u > 1 || v < 0 || v > 1) return 0;
      const h = cpu.field[Math.min(W - 1, Math.floor(v * W)) * W + Math.min(W - 1, Math.floor(u * W))];
      return Math.max(0, h) * U.tLift.value;
    },
    // lift whatever else is drawn on the ground (new road tiles and so on appear all the time)
    scan(root) {
      root.traverse((o) => {
        if (!o.material || o === earth || o.userData.noLift || o.userData.glow) return;
        const r = o.geometry && o.geometry.parameters && o.geometry.parameters.radius;
        if (r && r >= 1.005) return;                                 // clouds and anything else well above the ground
        (Array.isArray(o.material) ? o.material : [o.material]).forEach(addLift);
      });
    },
    dispose() { if (mesh) { world.remove(mesh); mesh.geometry.dispose(); } mat.dispose(); tex.dispose(); U.tLift.value = 0; if (CURRENT === self) CURRENT = null; },
  };
  CURRENT = self;
  return self;
}
