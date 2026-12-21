// Ocean currents on the globe (Dec 20, 2026).
//  - the real start: the ocean's usual surface flow, OSCAR's satellite-derived currents (Earth & Space Research, NASA;
//    via NOAA CoastWatch), one 5-day picture a month through 2012, averaged, at 1 degree (ocean/currents.json):
//    the Gulf Stream, the Kuroshio, the equatorial currents, the Antarctic Circumpolar Current and the rest.
//  - what the sea's warmth does to the weather is in ocean.js (it uses these currents); the ripples here are carried by
//    the same real currents.
// Drawn as the sun's reflection on the sea (Dec 20, 2026; first as streaks of light, then as drawn ripples, which the
// owner didn't want: from orbit single waves are far too small to see, and what shows the sea's surface is the sun
// glint). The glint's spread follows how rough the water is, from the wind: Cox & Munk (1954), the variance of the
// sea surface's slopes is 0.003 + 0.00512 x wind speed (m/s), using the simulated winds near the ground (weather.js).
// Calm water gives a small, bright glint; windy water a wide, dim one. Slicks and rougher patches vary it a little.
import * as THREE from "/vendor/three.min.js";
import { SUN } from "/sun.js";
import { countryIds } from "/lights.js";
import { NX as NXW, NY as NYW } from "/skysim.js";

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

const GLINT_V = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vP; varying vec2 vUv; varying vec3 vCam;
void main() {
  vP = position; vUv = uv;
  vCam = transpose(mat3(modelMatrix)) * (cameraPosition - modelMatrix[3].xyz);    // the camera, in the globe's own frame
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;
const GLINT_F = `
#include <logdepthbuf_pars_fragment>
uniform sampler2D uLand; uniform sampler2D uWind; uniform sampler2D uCloud; uniform vec3 uSun; uniform float uOpacity, uHasCloud, uLandOk, uHasWind;
varying vec3 vP; varying vec2 vUv; varying vec3 vCam;
const float PI = 3.14159265;
float hash(vec3 p) { return fract(sin(dot(p, vec3(127.1, 311.7, 74.7))) * 43758.5453); }
float vnoise(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash(i), hash(i + vec3(1, 0, 0)), f.x), mix(hash(i + vec3(0, 1, 0)), hash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(hash(i + vec3(0, 0, 1)), hash(i + vec3(1, 0, 1)), f.x), mix(hash(i + vec3(0, 1, 1)), hash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
void main() {
  #include <logdepthbuf_fragment>
  vec3 up = normalize(vP);
  float sea = uLandOk > 0.5 ? 1.0 - smoothstep(0.3, 0.7, texture2D(uLand, vUv).r) : 0.0;
  if (sea < 0.01) discard;
  vec3 V = normalize(vCam - vP), H = normalize(uSun + V);
  float mu = dot(up, uSun), mv = dot(up, V);
  if (mu <= 0.0 || mv <= 0.0) discard;
  // how rough the water is: the wind near the ground (Cox & Munk), with slicks and rougher patches
  float wind = uHasWind > 0.5 ? texture2D(uWind, vUv).r * 30.0 : 7.0;
  float patchy = 0.75 + 0.5 * vnoise(vP * 140.0) * (0.7 + 0.3 * vnoise(vP * 900.0));
  float s2 = (0.003 + 0.00512 * wind) * patchy;
  float cb = max(1e-3, dot(H, up)), t2 = (1.0 - cb * cb) / (cb * cb);
  float P = exp(-t2 / s2) / (PI * s2 * cb * cb * cb * cb);              // how many facets tilt to mirror the sun to you
  float F = 0.02 + 0.98 * pow(1.0 - max(0.0, dot(V, H)), 5.0);          // water reflects more at a slant (Fresnel)
  float g = PI * F * P / (4.0 * mv);                                    // reflectance, against the matte sea's few percent
  if (uHasCloud > 0.5) g *= 1.0 - 0.95 * smoothstep(0.06, 0.6, texture2D(uCloud, vUv).r);
  gl_FragColor = vec4(vec3(1.0, 0.96, 0.88) * min(1.0, g), 1.0) * sea * uOpacity;
}`;

export function addCurrents(world, tier) {
  const seg = tier === "low" ? 192 : 256;
  const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1); blank.needsUpdate = true;
  const windTex = new THREE.DataTexture(new Uint8Array(NXW * NYW * 4), NXW, NYW, THREE.RGBAFormat);
  windTex.wrapS = THREE.RepeatWrapping; windTex.magFilter = windTex.minFilter = THREE.LinearFilter;
  const U = {
    uLand: { value: blank }, uWind: { value: windTex }, uCloud: { value: null }, uSun: SUN.uSun, uOpacity: { value: 0 },
    uHasCloud: { value: 0 }, uLandOk: { value: 0 }, uHasWind: { value: 0 },
  };
  // added on top of the sea: light only (the sun's reflection)
  const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: GLINT_V, fragmentShader: GLINT_F, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
  // a little above the sea and finely divided: a coarser sphere dips below the globe's own between its corners
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.0025, seg, seg / 2), mat);
  mesh.renderOrder = 1; world.add(mesh);
  let gone = false, opacity = 0, winds = null, frame = 0;
  countryIds().then((r) => {           // the coasts
    if (!r || gone) return;
    const c = document.createElement("canvas"); c.width = 2048; c.height = 1024;
    const g = c.getContext("2d"), im = g.createImageData(2048, 1024);
    for (let i = 0, p = 0; i < r.idx.length; i++, p += 4) { const v = r.idx[i] ? 255 : 0; im.data[p] = im.data[p + 1] = im.data[p + 2] = v; im.data[p + 3] = 255; }
    g.putImageData(im, 0, 0);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
    U.uLand.value = t; U.uLandOk.value = 1;
  });
  // the simulated winds' speed on the sky's grid (2.5 degrees, south row first, as the sphere's own layout)
  function fillWind() {
    const d = windTex.image.data;
    for (let k = 0; k < NXW * NYW; k++) { const v = Math.min(255, Math.hypot(winds.W.U[k], winds.W.V[k]) / 30 * 255); d[4 * k] = v; d[4 * k + 3] = 255; }
    windTex.needsUpdate = true; U.uHasWind.value = 1;
  }
  return {
    setWorld() {},
    setWinds(w) { winds = w; },
    setClouds(t) { U.uCloud.value = t; U.uHasCloud.value = t ? 1 : 0; },
    update() {
      const want = U.uLandOk.value ? 1 : 0;
      opacity += (want - opacity) * 0.05; U.uOpacity.value = opacity; mesh.visible = opacity > 0.01;
      if (winds && ++frame % 30 === 1) fillWind();
    },
    dispose() { gone = true; world.remove(mesh); mesh.geometry.dispose(); mat.dispose(); windTex.dispose(); },
  };
}
