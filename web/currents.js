// Ocean currents on the globe (Dec 20, 2026).
//  - the real start: the ocean's usual surface flow, OSCAR's satellite-derived currents (Earth & Space Research, NASA;
//    via NOAA CoastWatch), one 5-day picture a month through 2012, averaged, at 1 degree (ocean/currents.json):
//    the Gulf Stream, the Kuroshio, the equatorial currents, the Antarctic Circumpolar Current and the rest.
//  - what the sea's warmth does to the weather is in ocean.js (it uses these currents); the ripples here are carried by
//    the same real currents.
// Drawn as glossy ripples that swirl with the currents (Dec 20, 2026, after the owner's pictures of rippling water;
// streaks of light, a drawn wave pattern and a sun glint came first). The ripples' crests follow the currents' own
// flow lines (the stream function of the real currents, ocean/stream.json), so they ring the great gyres, crowd
// together where the water runs fast (the Gulf Stream, the Kuroshio, the Agulhas) and spread out where it is slow,
// and they roll slowly outward. Shaded like water: deep blue in the troughs, bright along the crests. A picture of
// the flow, about the same size on screen at any zoom, not the real size of waves.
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
uniform sampler2D uLand; uniform sampler2D uPsi; uniform sampler2D uCloud; uniform vec3 uSun;
uniform float uOpacity, uHasCloud, uLandOk, uRings, uTime;
varying vec3 vP; varying vec2 vUv; varying vec3 vCam;
const float PI = 3.14159265;
float psiAt(float lat, float lon) { return texture2D(uPsi, vec2(mod(lon - 20.0, 360.0) / 360.0 + 0.5 / 360.0, (80.0 - lat + 0.5) / 161.0)).r; }
void main() {
  #include <logdepthbuf_fragment>
  vec3 up = normalize(vP);
  float lat = asin(clamp(up.y, -1.0, 1.0)) * 180.0 / PI;
  float lon = atan(up.z, -up.x) * 180.0 / PI - 180.0;
  if (abs(lat) > 79.0) discard;
  float sea = uLandOk > 0.5 ? 1.0 - smoothstep(0.3, 0.7, texture2D(uLand, vUv).r) : 0.0;
  if (sea < 0.01) discard;
  // the flow lines: the stream function and which way it rises (across the current)
  float psi = psiAt(lat, lon);
  float gx = (psiAt(lat, lon + 1.5) - psiAt(lat, lon - 1.5)) / max(0.1, cos(lat * PI / 180.0)) / 3.0;
  float gy = (psiAt(lat + 1.5, lon) - psiAt(lat - 1.5, lon)) / 3.0;
  vec3 north = normalize(vec3(0.0, 1.0, 0.0) - up * up.y + vec3(1e-5, 0.0, 0.0)), east = cross(north, up);
  float gl = length(vec2(gx, gy));
  vec3 across = gl > 1e-7 ? normalize(east * gx + north * gy) : east;
  // ripples along the flow lines, rolling slowly outward; faded where they'd be too close together to draw
  float ph = psi * uRings - uTime * 0.8;
  float fw = fwidth(ph);
  float amp = (1.0 - smoothstep(0.8, 2.2, fw)) * smoothstep(0.0, 0.02, gl * uRings);
  vec3 n = normalize(up + 0.6 * amp * cos(ph) * across);
  // lit like the pictures of water: a soft light from above and the sun, deep blue between, bright on the crests
  vec3 V = normalize(vCam - vP);
  vec3 Lk = normalize(up * 0.55 + V * 0.35 + north * 0.45);
  float shade = dot(n, Lk) - dot(up, Lk);
  vec3 R = reflect(-V, n);
  float hi = pow(max(dot(R, Lk), 0.0), 24.0) + 0.5 * pow(max(dot(R, uSun), 0.0), 60.0) * step(0.0, dot(up, uSun));
  float day = clamp(dot(up, uSun) * 4.0 + 0.45, 0.25, 1.0);
  vec3 deep = vec3(0.04, 0.16, 0.38), light = vec3(0.72, 0.86, 1.0);
  vec3 col = mix(deep, light, clamp(0.5 + shade * 2.2, 0.0, 1.0));
  col += vec3(1.0) * hi * amp * 0.9;
  float a = (0.06 + 0.5 * amp * abs(shade) + 0.55 * hi * amp) * day;
  if (uHasCloud > 0.5) a *= 1.0 - 0.9 * smoothstep(0.06, 0.8, texture2D(uCloud, vUv).r);
  gl_FragColor = vec4(col, clamp(a, 0.0, 0.6) * sea * uOpacity);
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
    uHasCloud: { value: 0 }, uLandOk: { value: 0 }, uRings: { value: 60 }, uTime: { value: 0 },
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
    update(dt, alt) {
      const want = ready && U.uLandOk.value ? 1 : 0;
      opacity += (want - opacity) * 0.05; U.uOpacity.value = opacity; mesh.visible = opacity > 0.01;
      U.uTime.value += Math.min(0.1, dt || 0);
      U.uRings.value = 3.5 / Math.max(0.02, alt);             // more rings as you zoom in, about the same spacing on screen
    },
    dispose() { gone = true; world.remove(mesh); mesh.geometry.dispose(); mat.dispose(); },
  };
}
