// Ocean currents on the globe (Dec 20, 2026).
//  - the real start: the ocean's usual surface flow, OSCAR's satellite-derived currents (Earth & Space Research, NASA;
//    via NOAA CoastWatch), one 5-day picture a month through 2012, averaged, at 1 degree (ocean/currents.json):
//    the Gulf Stream, the Kuroshio, the equatorial currents, the Antarctic Circumpolar Current and the rest.
//  - what the sea's warmth does to the weather is in ocean.js (it uses these currents); the ripples here are carried by
//    the same real currents.
// Drawn as ripples on the sea itself (Dec 20, 2026; first as streaks of light, which the owner didn't want): a
// moving wave pattern on the ocean's surface, carried along by the currents (faster water, faster-moving ripples),
// lit by the sun with a glint on the day side and faint at night. The ripples are drawn about the same size on screen
// at any zoom (a picture, not the real size of waves).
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

const RIPPLE_GLSL_V = `
#include <common>
#include <logdepthbuf_pars_vertex>
varying vec3 vP; varying vec2 vUv; varying vec3 vCam;
void main() {
  vP = position; vUv = uv;
  vCam = transpose(mat3(modelMatrix)) * (cameraPosition - modelMatrix[3].xyz);    // the camera, in the globe's own frame
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  #include <logdepthbuf_vertex>
}`;
const RIPPLE_GLSL_F = `
#include <logdepthbuf_pars_fragment>
uniform sampler2D uFlow; uniform sampler2D uLand; uniform sampler2D uCloud; uniform vec3 uSun; uniform float uTime, uWave, uOpacity, uHasCloud, uLandOk, uEnso;
varying vec3 vP; varying vec2 vUv; varying vec3 vCam;
const float PI = 3.14159265;
// several swells crossing at different angles (fixed directions around the globe, so no seams), carried by the flow
float swells(vec3 q, out vec3 grad) {
  vec3 G[6]; G[0] = normalize(vec3(0.62, 0.21, 0.75)); G[1] = normalize(vec3(-0.35, 0.83, 0.43)); G[2] = normalize(vec3(0.71, -0.54, -0.45)); G[3] = normalize(vec3(-0.12, -0.31, 0.94)); G[4] = normalize(vec3(0.9, 0.4, -0.2)); G[5] = normalize(vec3(-0.6, -0.7, 0.38));
  float km[6]; km[0] = 1.0; km[1] = 1.37; km[2] = 0.73; km[3] = 2.11; km[4] = 1.71; km[5] = 0.89;
  float am[6]; am[0] = 1.0; am[1] = 0.55; am[2] = 0.75; am[3] = 0.3; am[4] = 0.4; am[5] = 0.6;
  float kb = 2.0 * PI / uWave;
  // a slight warp so the swells bend and break up instead of making a regular grid
  vec3 wq = q + uWave * 0.45 * vec3(sin(dot(q, vec3(0.3, 0.8, 0.5)) * kb * 0.21 + 1.3), sin(dot(q, vec3(0.7, -0.2, 0.6)) * kb * 0.17 + 4.1), sin(dot(q, vec3(-0.5, 0.6, 0.6)) * kb * 0.23 + 2.2));
  float h = 0.0; grad = vec3(0.0);
  for (int i = 0; i < 6; i++) {
    float k = kb * km[i];
    float ph = dot(G[i], wq) * k - uTime * (2.4 + 0.7 * float(i));
    h += am[i] * sin(ph); grad += am[i] * k * cos(ph) * G[i];
  }
  return h;
}
void main() {
  #include <logdepthbuf_fragment>
  vec3 up = normalize(vP);
  float lat = asin(clamp(up.y, -1.0, 1.0)) * 180.0 / PI;
  float lon = atan(up.z, -up.x) * 180.0 / PI - 180.0;
  if (abs(lat) > 79.5) discard;
  float sea = uLandOk > 0.5 ? 1.0 - smoothstep(0.3, 0.7, texture2D(uLand, vUv).r) : 1.0;
  vec4 fl = texture2D(uFlow, vec2(mod(lon - 20.0, 360.0) / 360.0 + 0.5 / 360.0, (80.0 - lat + 0.5) / 161.0));
  sea *= fl.b;
  if (sea < 0.01) discard;
  vec2 f = (fl.rg * 2.0 - 1.0) * 2.0;                                   // m/s east, north
  vec3 north = normalize(vec3(0.0, 1.0, 0.0) - up * up.y + vec3(1e-5, 0.0, 0.0)), east = cross(north, up);
  vec3 F = east * f.x + north * f.y;
  // carried by the current: two copies of the pattern, each moved along the flow for a while and then reset, blended
  // so the resets don't show (a flow map)
  float T = uTime / 2.0, t1 = fract(T), t2 = fract(T + 0.5), w1 = 1.0 - abs(2.0 * t1 - 1.0);
  vec3 g1, g2;
  float h1 = swells(vP - F * uWave * 1.6 * t1, g1), h2 = swells(vP - F * uWave * 1.6 * t2 + vec3(0.37, 0.11, 0.53) * uWave, g2);
  vec3 grad = mix(g2, g1, w1);
  vec3 tg = grad - up * dot(grad, up);
  vec3 n = normalize(up - 0.02 * uWave * tg);
  float daySide = clamp(dot(up, uSun) * 5.0 + 0.25, 0.0, 1.0);
  float d = dot(n, uSun) - dot(up, uSun);
  vec3 cam = vCam;
  float spec = pow(max(dot(reflect(-uSun, n), normalize(cam - vP)), 0.0), 60.0) * daySide;
  float lit = d * mix(0.35, 1.0, daySide);
  vec3 col = lit > 0.0 ? vec3(0.82, 0.92, 1.0) : vec3(0.0, 0.02, 0.06);
  float a = (lit > 0.0 ? lit * 2.2 : -lit * 1.8) + spec * 0.7;
  col = mix(col, vec3(1.0, 0.97, 0.9), clamp(spec * 1.5, 0.0, 1.0));
  if (uHasCloud > 0.5) a *= 1.0 - 0.9 * smoothstep(0.06, 0.8, texture2D(uCloud, vUv).r);
  gl_FragColor = vec4(col, clamp(a, 0.0, 0.3) * sea * uOpacity);
}`;

export function addCurrents(world, tier) {
  const seg = tier === "low" ? 192 : 256;
  const flowTex = new THREE.DataTexture(new Uint8Array(4), 1, 1); flowTex.needsUpdate = true;
  const U = {
    uFlow: { value: flowTex }, uLand: { value: flowTex }, uCloud: { value: null }, uSun: SUN.uSun, uTime: { value: 0 },
    uWave: { value: 0.03 }, uOpacity: { value: 0 }, uHasCloud: { value: 0 }, uLandOk: { value: 0 }, uEnso: { value: 0 },
  };
  const mat = new THREE.ShaderMaterial({ uniforms: U, vertexShader: RIPPLE_GLSL_V, fragmentShader: RIPPLE_GLSL_F, transparent: true, depthWrite: false });
  // a little above the sea and finely divided: a coarser sphere dips below the globe's own between its corners
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.0025, seg, seg / 2), mat);
  mesh.renderOrder = 1; world.add(mesh);
  let gone = false, ready = false, opacity = 0;
  load().then((f) => {
    if (!f || gone) return;
    const d = new Uint8Array(f.w * f.h * 4);
    for (let k = 0; k < f.w * f.h; k++) {
      const wet = f.m[k >> 3] & (1 << (k & 7));
      d[4 * k] = Math.round(Math.max(0, Math.min(1, f.u[k] * f.q / 4 + 0.5)) * 255);
      d[4 * k + 1] = Math.round(Math.max(0, Math.min(1, f.v[k] * f.q / 4 + 0.5)) * 255);
      d[4 * k + 2] = wet ? 255 : 0; d[4 * k + 3] = 255;
    }
    const t = new THREE.DataTexture(d, f.w, f.h, THREE.RGBAFormat);
    t.wrapS = THREE.RepeatWrapping; t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
    U.uFlow.value = t; ready = true;
  });
  countryIds().then((r) => {           // the coasts, sharper than the currents' 1-degree grid
    if (!r || gone) return;
    const c = document.createElement("canvas"); c.width = 2048; c.height = 1024;
    const g = c.getContext("2d"), im = g.createImageData(2048, 1024);
    for (let i = 0, p = 0; i < r.idx.length; i++, p += 4) { const v = r.idx[i] ? 255 : 0; im.data[p] = im.data[p + 1] = im.data[p + 2] = v; im.data[p + 3] = 255; }
    g.putImageData(im, 0, 0);
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false;
    U.uLand.value = t; U.uLandOk.value = 1;
  });
  return {
    setWorld(gd) { if (gd && typeof gd.enso === "number") U.uEnso.value = gd.enso; },
    setWinds() {},
    setClouds(t) { U.uCloud.value = t; U.uHasCloud.value = t ? 1 : 0; },
    update(dt, alt) {
      const want = ready ? 1 : 0;
      opacity += (want - opacity) * 0.05; U.uOpacity.value = opacity; mesh.visible = opacity > 0.01;
      U.uTime.value += Math.min(0.1, dt);
      U.uWave.value = Math.max(0.0004, Math.min(0.04, 0.014 * alt));     // ripples about the same size on screen at any zoom
    },
    dispose() { gone = true; world.remove(mesh); mesh.geometry.dispose(); mat.dispose(); },
  };
}
