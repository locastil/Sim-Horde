// Ocean currents on the globe (Dec 20, 2026), the way the clouds work: the real ocean to start, then the simulation's.
//  - the real start: the ocean's usual surface flow, OSCAR's satellite-derived currents (Earth & Space Research, NASA;
//    via NOAA CoastWatch), one 5-day picture a month through 2012, averaged, at 1 degree (ocean/currents.json):
//    the Gulf Stream, the Kuroshio, the equatorial currents, the Antarctic Circumpolar Current and the rest.
//  - simulated after it: the wind-driven part follows the simulation's own winds (weather.js): where the simulated
//    winds blow harder or from another way than the month's usual, the surface water is pushed along at about 1.5%
//    of the difference, turned 45 degrees to the right of the wind in the north and to the left in the south (Ekman
//    drift; surface wind-driven currents run about 1-3% of the wind's speed).
//  - El Nino and La Nina (the simulation's index): in an El Nino the equatorial Pacific's westward current weakens or
//    turns east, about 0.25 m/s per degree of the index; in a La Nina it runs stronger.
// Drawn as streaks of light that drift with the water, about four days of flow a second, brighter where it's faster.
import * as THREE from "/vendor/three.min.js";
import { NX, NY, LAT0, DEG } from "/skysim.js";

const COUNT = { low: 5000, medium: 9000, high: 14000, epic: 20000 };
const K = 20;                       // points in each streak's trail
const PUSH = 2;                     // frames between trail points
const WAVE_KM = 14, WAVE_S = 0.55;  // the streaks ripple side to side as they go: up to 14 km, a ripple every half second
const DAYS_PER_SEC = 4;             // how fast the water moves on screen
const EK = 0.015, ENSO_U = 0.25;    // wind-driven share of the wind's speed; El Nino current change, m/s per degree
const R = 1.0012;                   // just above the sea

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

// the simulated winds' difference from the month's usual, at a place (m/s east, north)
function windGap(w, lat, lon, out) {
  const y = (lat - LAT0) / DEG, x = ((lon + 180) % 360 + 360) % 360 / DEG;
  const j0 = Math.max(0, Math.min(NY - 2, Math.floor(y))), i0 = Math.floor(x) % NX, fy = Math.max(0, Math.min(1, y - j0)), fx = x - Math.floor(x);
  let a = 0, b = 0;
  for (let dj = 0; dj < 2; dj++) for (let di = 0; di < 2; di++) {
    const k = (j0 + dj) * NX + (i0 + di) % NX, t = (di ? fx : 1 - fx) * (dj ? fy : 1 - fy);
    a += t * (w.W.U[k] - w.clim.U[k]); b += t * (w.W.V[k] - w.clim.V[k]);
  }
  out[0] = a; out[1] = b;
  return out;
}

export function addCurrents(world, tier) {
  const N = COUNT[tier] || COUNT.medium;
  const pos = new Float32Array(N * K * 3), col = new Float32Array(N * K * 4);
  const lat = new Float32Array(N), lon = new Float32Array(N), age = new Float32Array(N), life = new Float32Array(N), spd = new Float32Array(N);
  const ph = new Float32Array(N).map(() => Math.random() * Math.PI * 2);
  const g = new THREE.BufferGeometry();
  const pa = new THREE.BufferAttribute(pos, 3), ca = new THREE.BufferAttribute(col, 4);
  pa.setUsage(THREE.DynamicDrawUsage); ca.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute("position", pa); g.setAttribute("color", ca);
  const idx = new Uint32Array(N * (K - 1) * 2);
  for (let p = 0, o = 0; p < N; p++) for (let s = 0; s < K - 1; s++) { idx[o++] = p * K + s; idx[o++] = p * K + s + 1; }
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.1);
  const mat = new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, opacity: 0 });
  // under thick simulated cloud the streaks fade (the clouds are see-through, and drawn after them)
  const CU = { uCloud: { value: null }, uHasCloud: { value: 0 } };
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, CU);
    sh.vertexShader = "varying vec2 vCuv;\n" + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
  { float la = asin(clamp(position.y / length(position), -1.0, 1.0)); float ph = atan(position.z, -position.x); if (ph < 0.0) ph += 6.2831853;
    vCuv = vec2(ph / 6.2831853, 0.5 + la / 3.1415927); }`);
    sh.fragmentShader = "uniform sampler2D uCloud; uniform float uHasCloud; varying vec2 vCuv;\n" + sh.fragmentShader.replace("#include <color_fragment>", `#include <color_fragment>
  if (uHasCloud > 0.5) diffuseColor.a *= 1.0 - 0.92 * smoothstep(0.06, 0.8, texture2D(uCloud, vCuv).r);`);
  };
  mat.customProgramCacheKey = () => "currents";
  const lines = new THREE.LineSegments(g, mat); lines.renderOrder = 2; lines.frustumCulled = false;
  world.add(lines);
  let frame = 0, ready = false, enso = 0, winds = null, opacity = 0;
  const tmp = [0, 0], tw = [0, 0];
  const xyz = (la, lo, o) => {
    const a = la * Math.PI / 180, phi = (lo + 180) * Math.PI / 180, c = Math.cos(a);   // as the globe's own (globe.js)
    pos[o] = -Math.cos(phi) * c * R; pos[o + 1] = Math.sin(a) * R; pos[o + 2] = Math.sin(phi) * c * R;
  };
  function spawn(p) {
    const f = field;
    for (let tries = 0; tries < 20; tries++) {
      const k = f.ocean[Math.floor(Math.random() * f.ocean.length)];
      const la = f.lat0 - Math.floor(k / f.w) * f.step + (Math.random() - 0.5) * f.step;
      if (Math.random() > Math.cos(la * Math.PI / 180)) continue;            // even over the sphere, not crowded at the poles
      lat[p] = la; lon[p] = f.lon0 + (k % f.w) * f.step + (Math.random() - 0.5) * f.step;
      break;
    }
    age[p] = 0; life[p] = 3 + Math.random() * 5; spd[p] = 0;
    const o = p * K * 3; xyz(lat[p], lon[p], o);
    for (let s = 1; s < K; s++) { pos[o + s * 3] = pos[o]; pos[o + s * 3 + 1] = pos[o + 1]; pos[o + s * 3 + 2] = pos[o + 2]; }
    for (let s = 0; s < K; s++) col[(p * K + s) * 4 + 3] = 0;
  }
  // the current here now: the real usual flow, plus the wind-driven change, plus El Nino's
  function flow(la, lo, out) {
    if (!real(la, lo, out)) return null;
    if (winds) {
      windGap(winds, la, lo, tw);
      const turn = -Math.PI / 4 * Math.sign(la) * Math.min(1, Math.abs(la) / 10), c = Math.cos(turn), s = Math.sin(turn);
      out[0] += EK * (tw[0] * c - tw[1] * s); out[1] += EK * (tw[0] * s + tw[1] * c);
    }
    const plo = ((lo % 360) + 360) % 360;
    if (enso && Math.abs(la) < 8 && plo >= 140 && plo <= 280) out[0] += ENSO_U * enso * Math.exp(-((la / 3) ** 2));
    return out;
  }
  load().then((f) => { if (!f) return; for (let p = 0; p < N; p++) { spawn(p); age[p] = Math.random() * life[p]; } ready = true; });
  return {
    setWorld(gd) { if (gd && typeof gd.enso === "number") enso = Math.max(-2.5, Math.min(3, gd.enso)); },
    setWinds(w) { winds = w; },
    setClouds(t) { CU.uCloud.value = t; CU.uHasCloud.value = t ? 1 : 0; },
    update(dt, alt) {
      const want = ready ? Math.max(0, Math.min(1, (3.6 - alt) / 0.6)) : 0;
      opacity += (want - opacity) * 0.1; mat.opacity = opacity; lines.visible = opacity > 0.01;
      if (!lines.visible) return;
      dt = Math.min(0.1, dt);
      // farther out, the water moves faster on screen and the ripples are wider, so the streaks and their waves look
      // about the same size on screen at any zoom (at 14 km a ripple vanished when the whole globe was in view)
      const zf = Math.max(0.5, Math.min(5, alt / 0.7));
      const sec = dt * DAYS_PER_SEC * zf * 86400, push = ++frame % PUSH === 0;
      for (let p = 0; p < N; p++) {
        age[p] += dt;
        const f = flow(lat[p], lon[p], tmp);
        if (!f || age[p] > life[p]) { spawn(p); continue; }
        const c = Math.max(0.15, Math.cos(lat[p] * Math.PI / 180));
        lat[p] += f[1] * sec / 111000; lon[p] += f[0] * sec / (111000 * c);
        if (lat[p] > 79 || lat[p] < -79) { spawn(p); continue; }
        spd[p] = Math.hypot(f[0], f[1]);
        const o = p * K * 3, oc = p * K * 4;
        if (push) {                                    // the trail moves on: each point takes the one before it
          pos.copyWithin(o + 3, o, o + (K - 1) * 3);
          col.copyWithin(oc + 4, oc, oc + (K - 1) * 4);
        }
        // drawn with a ripple across the flow, so each streak is a wave, not a straight line
        // the ripple grows with the water's speed (about a tenth of the streak's length), so slow water doesn't zigzag
        const amp = Math.min(WAVE_KM, spd[p] * 20) * zf;
        const w = amp * Math.sin(age[p] * 2 * Math.PI / WAVE_S + ph[p]) / Math.max(1e-6, spd[p]);
        xyz(lat[p] + f[0] * w / 111, lon[p] - f[1] * w / (111 * c), o);
        // brighter where the water is faster; fading in when born and out before it ends; the tail fainter
        const b = Math.min(1, 0.2 + spd[p] * 1.6) * Math.min(1, age[p] / 0.6, (life[p] - age[p]) / 0.8);
        col[oc] = 0.62; col[oc + 1] = 0.86; col[oc + 2] = 1.0; col[oc + 3] = b;
        if (push) for (let s = 1; s < K; s++) col[oc + s * 4 + 3] *= 1 - 1 / K;
      }
      pa.needsUpdate = true; ca.needsUpdate = true;
    },
    dispose() { world.remove(lines); g.dispose(); mat.dispose(); },
  };
}
