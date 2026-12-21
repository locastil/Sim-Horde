// Ocean currents on the globe (Dec 20, 2026).
//  - the real start: the ocean's usual surface flow, OSCAR's satellite-derived currents (Earth & Space Research, NASA;
//    via NOAA CoastWatch), one 5-day picture a month through 2012, averaged, at 1 degree (ocean/currents.json):
//    the Gulf Stream, the Kuroshio, the equatorial currents, the Antarctic Circumpolar Current and the rest.
//  - what the sea's warmth does to the weather is in ocean.js (it uses these currents); the ripples here are carried by
//    the same real currents.
// Drawn the way you'd sketch water by hand (Dec 20, 2026, at the owner's request: "simple... like (((" ): little
// groups of three curved ripple marks scattered over the sea, each turned to face the way the real current flows
// there (from the stream function of the real currents, ocean/stream.json), in a darker ocean blue. No
// shading or gloss. About the same size on screen at any zoom. (Streaks of light, a wave pattern, a sun glint,
// glossy ripples and long flow lines came first, and were taken out.)
import * as THREE from "/vendor/three.min.js";
import { SUN } from "/sun.js";
import { countryIds } from "/lights.js";

let field = null, loading = null;
export function load() {
  return loading || (loading = fetch("/ocean/currents.json").then((r) => r.json()).then((d) => {
    const dec = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
    const u = new Int8Array(dec(d.u).buffer), v = new Int8Array(dec(d.v).buffer), m = dec(d.mask);
    const ocean = [];
    for (let k = 0; k < d.w * d.h; k++) if (m[k >> 3] & (1 << (k & 7))) ocean.push(k);
    field = { ...d, u, v, m, ocean };
    return field;
  }).catch(() => null));
}
const wet = (k) => field.m[k >> 3] & (1 << (k & 7));

// the real usual current at a place (m/s east, north), bilinear over the ocean cells; null on land
export function real(lat, lon, out) {
  const f = field, x = ((lon - f.lon0) % 360 + 360) % 360 / f.step, y = (f.lat0 - lat) / f.step;
  if (y < 0 || y > f.h - 1) return null;
  const i0 = Math.floor(x), j0 = Math.floor(y), fx = x - i0, fy = y - j0;
  let su = 0, sv = 0, sw = 0;
  for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
    const j = Math.min(f.h - 1, j0 + dj), i = (i0 + di) % f.w, k = j * f.w + i;
    if (!wet(k)) continue;
    const w = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy);
    su += w * f.u[k]; sv += w * f.v[k]; sw += w;
  }
  if (sw < 0.35) return null;
  out[0] = su / sw * f.q; out[1] = sv / sw * f.q;
  return out;
}

const SWIRL_V = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vP; varying vec2 vUv; varying vec3 vCam;
void main() {
  vP = position; vUv = uv;
  vCam = transpose(mat3(modelMatrix)) * (cameraPosition - modelMatrix[3].xyz);    // the camera, in the globe's own frame
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;
const SWIRL_F = `
#include <logdepthbuf_pars_fragment>
uniform sampler2D uLand; uniform sampler2D uPsi; uniform sampler2D uCloud; uniform sampler2D uBase; uniform vec3 uSun;
uniform float uOpacity, uHasCloud, uLandOk, uHasBase, uCell, uTime;
varying vec3 vP; varying vec2 vUv; varying vec3 vCam;
const float PI = 3.14159265;
float psiAt(float lat, float lon) { return texture2D(uPsi, vec2(mod(lon - 20.0, 360.0) / 360.0 + 0.5 / 360.0, (80.0 - lat + 0.5) / 161.0)).r; }
float hash2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
void main() {
  #include <logdepthbuf_fragment>
  vec3 up = normalize(vP);
  float lat = asin(clamp(up.y, -1.0, 1.0)) * 180.0 / PI;
  float lon = atan(up.z, -up.x) * 180.0 / PI - 180.0;
  if (abs(lat) > 76.0) discard;
  float sea = uLandOk > 0.5 ? 1.0 - smoothstep(0.3, 0.7, texture2D(uLand, vUv).r) : 0.0;
  if (sea < 0.01) discard;
  // the sea in cells about the size of a mark; some cells get a mark. Each pixel looks at its own cell and the
  // eight around it, so a mark is never cut off at a cell's edge
  float cl = max(0.2, cos(lat * PI / 180.0));
  vec2 q = vec2(lon * cl, lat);
  vec2 c0 = floor(q / uCell);
  float a = 0.0;
  for (int dy = -1; dy <= 1; dy++) for (int dx = -1; dx <= 1; dx++) {
    vec2 cell = c0 + vec2(float(dx), float(dy));
    float on = step(0.55, hash2(cell));                          // (off, not skipped: the stroke width needs every cell)
    vec2 mid = (cell + 0.5 + (vec2(hash2(cell + 3.1), hash2(cell + 7.7)) - 0.5) * 0.2) * uCell;
    // which way the current runs at the mark (along the flow lines of the real currents)
    float mlon = mid.x / cl, mlat = mid.y;
    float gx = (psiAt(mlat, mlon + 1.5) - psiAt(mlat, mlon - 1.5)) / cl / 3.0;
    float gy = (psiAt(mlat + 1.5, mlon) - psiAt(mlat - 1.5, mlon)) / 3.0;
    vec2 f = vec2(-gy, gx);
    f = length(f) > 1e-7 ? normalize(f) : vec2(1.0, 0.0);
    // a light motion: each mark sways gently back and forth along the current, at its own pace
    float hp = hash2(cell + 5.3) * 6.2832;
    mid += f * uCell * 0.06 * sin(uTime * 0.9 + hp);
    // three evenly spaced arcs around a point just ahead of the mark, drawn on the side behind it, so the shortest arc
    // leads the way the water goes; each over the same 100 degrees, ends tapered
    vec2 p = q - (mid + f * uCell * 0.16);
    float r = length(p) / (uCell * 0.1);
    float facing = -dot(p / max(1e-6, length(p)), f);
    float n = clamp(floor(r + 0.5), 1.0, 3.0);
    float px = abs(r - n) / max(1e-6, fwidth(r));                // distance from the arc's line, in screen pixels
    float stroke = 1.0 - smoothstep(0.55, 1.35, px);             // about a 2-pixel line, smooth edges
    float ends = smoothstep(0.62, 0.78, facing);                  // the arc spans about 100 degrees, ends fading
    a = max(a, stroke * ends * on);
  }
  if (a < 0.01) discard;
  // a darker ocean blue, blended with the sea's own colour under the mark
  vec3 base = uHasBase > 0.5 ? texture2D(uBase, vUv).rgb : vec3(0.06, 0.16, 0.32);
  vec3 col = mix(base, vec3(0.01, 0.05, 0.15), 0.8);
  float day = clamp(dot(up, uSun) * 4.0 + 0.5, 0.4, 1.0);
  // underneath the clouds: hidden wherever there's cloud, even thin cloud (the clouds are partly see-through)
  if (uHasCloud > 0.5) a *= 1.0 - smoothstep(0.02, 0.3, texture2D(uCloud, vUv).r);
  gl_FragColor = vec4(col * day, 0.8 * a * sea * uOpacity);
  #include <colorspace_fragment>
}`;

let psiP = null;
function loadPsi() {
  return psiP || (psiP = fetch("/ocean/stream.json").then((r) => r.json()).then((d) => {
    const raw = Uint8Array.from(atob(d.psi), (c) => c.charCodeAt(0)), q = new Int16Array(raw.buffer);
    const f = new Float32Array(q.length); for (let i = 0; i < q.length; i++) f[i] = q[i] / 32767;
    return { w: d.w, h: d.h, f };
  }).catch(() => null));
}

export function addCurrents(world, tier, renderer) {
  const seg = tier === "low" ? 192 : 256;
  const blank = new THREE.DataTexture(new Float32Array(4), 1, 1, THREE.RGBAFormat, THREE.FloatType); blank.needsUpdate = true;
  const U = {
    uLand: { value: blank }, uPsi: { value: blank }, uCloud: { value: null }, uSun: SUN.uSun, uOpacity: { value: 0 },
    uHasCloud: { value: 0 }, uLandOk: { value: 0 }, uCell: { value: 3 }, uTime: { value: 0 }, uBase: { value: null }, uHasBase: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: SWIRL_V, fragmentShader: SWIRL_F, transparent: true, depthWrite: false });
  // a little above the sea and finely divided: a coarser sphere dips below the globe's own between its corners
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.0025, seg, seg / 2), mat);
  mesh.renderOrder = 1; world.add(mesh);
  let gone = false, opacity = 0, ready = false;
  loadPsi().then((p) => {
    if (!p || gone) return;
    // smooth between grid points: full floats where the graphics card can blend them, half floats where not
    const linear = !renderer || renderer.extensions.has("OES_texture_float_linear");
    let t;
    if (linear) t = new THREE.DataTexture(p.f, p.w, p.h, THREE.RedFormat, THREE.FloatType);
    else { const h = new Uint16Array(p.f.length); for (let i = 0; i < h.length; i++) h[i] = THREE.DataUtils.toHalfFloat(p.f[i]); t = new THREE.DataTexture(h, p.w, p.h, THREE.RedFormat, THREE.HalfFloatType); }
    t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
    U.uPsi.value = t; ready = true;
  });
  countryIds().then((r) => {           // the coasts
    if (!r || gone) return;
    const c = document.createElement("canvas"); c.width = 2048; c.height = 1024;
    const g = c.getContext("2d"), im = g.createImageData(2048, 1024);
    for (let i = 0, p = 0; i < r.idx.length; i++, p += 4) { const v = r.idx[i] ? 255 : 0; im.data[p] = im.data[p + 1] = im.data[p + 2] = v; im.data[p + 3] = 255; }
    g.putImageData(im, 0, 0);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
    U.uLand.value = t; U.uLandOk.value = 1;
  });
  return {
    setWorld() {},
    setWinds() {},
    setClouds(t) { U.uCloud.value = t; U.uHasCloud.value = t ? 1 : 0; },
    setBase(t) { U.uBase.value = t; U.uHasBase.value = t ? 1 : 0; },         // the globe's own picture, for the sea's colour
    update(dt, alt) {
      const want = ready && U.uLandOk.value ? 1 : 0;
      opacity += (want - opacity) * 0.05; U.uOpacity.value = opacity; mesh.visible = opacity > 0.01;
      U.uTime.value += Math.min(0.1, dt || 0);
      U.uCell.value = Math.max(0.02, Math.min(8, 2.2 * alt));    // degrees: marks about the same size on screen at any zoom
    },
    dispose() { gone = true; world.remove(mesh); mesh.geometry.dispose(); mat.dispose(); },
  };
}
