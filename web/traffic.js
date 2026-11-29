// Air and sea traffic on the zoomed-out globe. An illustration driven by the simulation, not real tracking:
// flights link each country's main city to its main trading partners, and thin out where there's fighting;
// ships follow the real main sea lanes, thin out when the world economy shrinks, and reroute around the
// Cape of Good Hope when there's fighting by the Red Sea, or stay out of the Gulf when fighting closes Hormuz.
import * as THREE from "/vendor/three.min.js";

const D = Math.PI / 180;
function vec(lon, lat, r) {                       // same mapping as the globe's texture
  const phi = (lon + 180) * D, la = lat * D;
  return new THREE.Vector3(-Math.cos(phi) * Math.cos(la) * r, Math.sin(la) * r, Math.sin(phi) * Math.cos(la) * r);
}
function slerp(a, b, f, out) {                    // a, b unit vectors
  const w = Math.acos(Math.max(-1, Math.min(1, a.dot(b))));
  if (w < 1e-6) return out.copy(a);
  const s = Math.sin(w), A = Math.sin((1 - f) * w) / s, B = Math.sin(f * w) / s;
  return out.set(a.x * A + b.x * B, a.y * A + b.y * B, a.z * A + b.z * B);
}

// Main sea lanes, as waypoints (lon, lat) through open water.
const ASIA_SUEZ = [[121.8, 30.8], [120.2, 24.5], [114.6, 21.8], [110, 10], [104.2, 1.2], [100, 4], [95, 6.2], [80.6, 5.2], [60, 12], [48, 12.4],
  [43.4, 12.6], [38, 20], [32.6, 29.6], [32.4, 31.4], [25, 34], [12, 37.4], [0, 37], [-5.6, 35.95], [-10, 37], [-10, 43.5], [-5, 48.5], [-2, 50.1], [2, 51.2], [3.8, 51.95]];
const ASIA_CAPE = [[121.8, 30.8], [120.2, 24.5], [114.6, 21.8], [110, 10], [104.2, 1.2], [100, 4], [95, 6.2], [80.6, 5.2], [60, -10], [55, -25], [35, -37], [18.5, -35.6],
  [5, -20], [-5, 0], [-20, 20], [-15, 37], [-10, 43.5], [-5, 48.5], [-2, 50.1], [2, 51.2], [3.8, 51.95]];
const PACIFIC = [[121.8, 30.8], [126, 31.2], [140, 33], [180, 42], [-140, 38], [-121, 33.9], [-119, 33.6], [-118.35, 33.62], [-118.22, 33.71]];   // into San Pedro Bay, north of Catalina
const KOREA_JAPAN = [[129.3, 34.9], [129, 33.2], [131.5, 30.8], [140, 33], [180, 42], [-140, 44], [-124.8, 47.5]];
const ATLANTIC = [[-2, 50.1], [-20, 48], [-50, 42], [-70.5, 40.2], [-73.8, 40.4]];
const PANAMA = [[-73.8, 40.4], [-72, 30], [-73.6, 20.4], [-77, 14], [-79.9, 9.6], [-79.5, 8.3], [-82, 6], [-100, 14], [-112, 20], [-118, 30], [-117.9, 33.4], [-118.15, 33.62], [-118.22, 33.71]];
const GULF = [[50.5, 27.2], [56.3, 26.4], [57.5, 24.5], [62, 20], [75, 6], [80.6, 5.2], [95, 6.2], [100, 4], [104.2, 1.2], [110, 10], [114.6, 21.8], [120.2, 24.5], [121.8, 30.8]];
const GULF_WEST = [[50.5, 27.2], [56.3, 26.4], [57.5, 24.5], [62, 20], [60, 12], [48, 12.4], [43.4, 12.6], [38, 20], [32.6, 29.6], [32.4, 31.4], [25, 34], [12, 37.4], [0, 37], [-5.6, 35.95], [-10, 37], [-10, 43.5], [-5, 48.5], [-2, 50.1], [2, 51.2], [3.8, 51.95]];
const BRAZIL = [[-46.2, -24.3], [-41, -24.2], [-38, -20], [-30, -5], [-20, 20], [-15, 37], [-10, 43.5], [-5, 48.5], [-2, 50.1], [2, 51.2], [3.8, 51.95]];
const BRAZIL_ASIA = [[-46.2, -24.3], [-30, -32], [18.5, -35.6], [35, -37], [55, -25], [80, -5], [95, 6.2], [100, 4], [104.2, 1.2], [110, 10], [114.6, 21.8], [120.2, 24.5], [121.8, 30.8]];
const WEST_AFRICA = [[3.3, 5.8], [-5, 0], [-20, 20], [-15, 37], [-10, 43.5], [-5, 48.5], [-2, 50.1], [2, 51.2], [3.8, 51.95]];
const AUSTRALIA = [[151.5, -34], [155, -25], [154, -12], [150, -2], [135, 8], [127, 15], [123, 22.5], [122.6, 26], [121.8, 30.8]];
// The busiest ports: ships waiting at anchor offshore (centre, spread in degrees, how many) and the lit terminals
// (a box: west, south, east, north). Los Angeles and Long Beach together are the busiest port in the Americas.
const PORTS = [
  { name: "Los Angeles / Long Beach", anchor: [-118.16, 33.68], spread: 0.07, n: 26, quay: [-118.29, 33.71, -118.16, 33.775] },
  { name: "Shanghai", anchor: [122.35, 30.75], spread: 0.15, n: 40, quay: [121.95, 30.6, 122.1, 30.68] },
  { name: "Singapore", anchor: [103.95, 1.22], spread: 0.12, n: 45, quay: [103.62, 1.26, 103.85, 1.3] },
  { name: "Rotterdam", anchor: [3.75, 52.05], spread: 0.08, n: 18, quay: [3.98, 51.93, 4.12, 51.98] },
  { name: "Busan", anchor: [129.1, 35.0], spread: 0.06, n: 14, quay: [128.78, 35.05, 128.88, 35.1] },
  { name: "New York / New Jersey", anchor: [-73.85, 40.43], spread: 0.05, n: 10, quay: [-74.16, 40.66, -74.1, 40.7] },
  { name: "Jebel Ali", anchor: [54.95, 25.1], spread: 0.08, n: 14, quay: [55.0, 24.98, 55.08, 25.04] },
  { name: "Santos", anchor: [-46.25, -24.1], spread: 0.06, n: 12, quay: [-46.33, -23.98, -46.28, -23.92] },
  { name: "Sydney (Port Botany)", anchor: [151.35, -34.05], spread: 0.06, n: 6, quay: [151.2, -33.98, 151.24, -33.96] },
  { name: "Lagos", anchor: [3.35, 6.3], spread: 0.08, n: 16, quay: [3.35, 6.43, 3.4, 6.46] },
];
// Los Angeles to Honolulu: the container route that supplies Hawaii
const HAWAII = [[-118.22, 33.71], [-118.35, 33.62], [-119, 33.6], [-121, 33.0], [-140, 27], [-157.5, 21.15], [-157.88, 21.3]];
// places a country's few biggest cities miss, far from the rest of it, busy with visitors: [country number, lon, lat,
// people, how much busier than their size (tourism), foreign links by country number]
const REMOTE = [
  ["840", -157.92, 21.32, 1000000, 3, ["392", "036"]],          // Honolulu: the US mainland, Tokyo and Sydney
  ["840", -149.9, 61.2, 300000, 1.5, []],                       // Anchorage
  ["724", -15.43, 28.1, 900000, 2.5, ["826", "276"]],           // Las Palmas, Canary Islands: Spain, London and Germany
];
const LANES = [
  { p: ASIA_SUEZ, w: 10, via: "suez" }, { p: ASIA_CAPE, w: 2, via: "cape" }, { p: PACIFIC, w: 8 }, { p: KOREA_JAPAN, w: 4 }, { p: ATLANTIC, w: 7 },
  { p: PANAMA, w: 4 }, { p: GULF, w: 6, via: "hormuz" }, { p: GULF_WEST, w: 3, via: "hormuz+suez" }, { p: BRAZIL, w: 3 }, { p: BRAZIL_ASIA, w: 3 },
  { p: WEST_AFRICA, w: 2 }, { p: AUSTRALIA, w: 4 }, { p: HAWAII, w: 1.5 },
];

function path(points, r) {                         // a polyline sampled on the sphere every ~1 degree, with running length
  const pts = [], cum = [0], t = new THREE.Vector3();
  for (let i = 1; i < points.length; i++) {
    const a = vec(points[i - 1][0], points[i - 1][1], 1), b = vec(points[i][0], points[i][1], 1);
    const n = Math.max(2, Math.ceil(a.angleTo(b) / D));
    for (let k = i === 1 ? 0 : 1; k <= n; k++) pts.push(slerp(a, b, k / n, t).clone().multiplyScalar(r));
  }
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
  return { pts, cum, len: cum[cum.length - 1] };
}
function along(p, s, out) {
  let lo = 0, hi = p.cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (p.cum[m] < s) lo = m; else hi = m; }
  const f = (s - p.cum[lo]) / ((p.cum[hi] - p.cum[lo]) || 1);
  return out.copy(p.pts[lo]).lerp(p.pts[hi], f);
}

const COUNTS = { low: [300, 250], medium: [700, 450], high: [1200, 700], epic: [1800, 1000] };   // [planes, ships]

let carried = null;                                   // planes and ships in flight, kept when the globe is rebuilt

export function addTraffic(world, tier, data) {
  const group = new THREE.Group();
  world.add(group);
  const [maxPlanes, maxShips] = COUNTS[tier] || COUNTS.medium;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  let planes = carried ? carried.planes : [], ships = carried ? carried.ships : [], pGeo = null, sGeo = null, lines = [];
  carried = null;

  function clear() {
    for (const o of [...group.children]) { group.remove(o); o.geometry && o.geometry.dispose(); o.material && o.material.dispose(); }
    lines = [];
  }

  // every month the routes are worked out again from the simulated world; the planes and ships already flying
  // keep their places (only the extra or fewer ones change), so nothing jumps
  let seeded = 1;
  const rand = () => ((seeded = (seeded * 16807) % 2147483647) / 2147483647);
  function setData(data) {
    const { globe, markets, cities } = data;
    clear();
    const oldShips = new Map(), oldPlanes = new Map();
    for (const q of ships) { if (q.gone) continue; if (!oldShips.has(q.key)) oldShips.set(q.key, []); oldShips.get(q.key).push(q); }
    for (const q of planes) { if (q.gone) continue; if (!oldPlanes.has(q.r.key)) oldPlanes.set(q.r.key, []); oldPlanes.get(q.r.key).push(q); }
    const reuse = (m, k) => { const l = m.get(k); return l && l.length ? l.shift() : null; };
    const old = new Set([...ships, ...planes].filter((q) => !q.gone));
    const G = (globe && globe.nations) || {}, M = (markets && markets.nations) || {}, C = (cities && cities.cities) || {};
    const fighting = (num) => !!(G[num] && G[num].conflict);
    const growth = markets && markets.world && markets.world.growth != null ? markets.world.growth : 2.5;
    const trade = Math.max(0.45, Math.min(1.25, 1 + 0.06 * (growth - 2.5)));

    // ---- ships
    const redSea = ["887", "818", "232", "262", "706"].some(fighting), hormuz = ["364", "512", "784"].some(fighting);
    const lanes = LANES.map((L, li) => {
      let w = L.w;
      if (L.via && L.via.includes("suez") && redSea) w *= 0.15;
      if (L.via === "cape" && redSea) w *= 4;
      if (L.via && L.via.includes("hormuz") && hormuz) w *= 0.2;
      return { ...L, w, key: li, path: path(L.p, 1.00008) };
    });
    const wsum = lanes.reduce((a, l) => a + l.w, 0);
    const nShips = Math.round(maxShips * trade);
    ships = [];
    for (const l of lanes) {
      const n = Math.round(nShips * l.w / wsum);
      for (let i = 0; i < n; i++) {
        const o = reuse(oldShips, l.key);
        const out = Math.random() < 0.5, fresh = old.size > 0;   // after the first time, new ships leave port
        ships.push(o ? { ...o, p: l.path, retire: false } : { key: l.key, p: l.path, s: fresh ? (out ? 0 : l.path.len) : Math.random() * l.path.len, dir: fresh ? (out ? 1 : -1) : (Math.random() < 0.5 ? 1 : -1), v: 0.01 * (0.8 + Math.random() * 0.4) });
      }
      const lg = new THREE.BufferGeometry().setFromPoints(l.path.pts);
      group.add(new THREE.Line(lg, new THREE.LineBasicMaterial({ color: 0xffb547, transparent: true, opacity: 0.12 * Math.min(1, l.w / 3), depthWrite: false })));
    }

    // ---- flights: domestic hops between each country's main cities, short hops to neighbours, and long-haul
    // routes to main trading partners. Busier the bigger and richer a country is; far fewer where there's fighting.
    const B = (data.base && data.base.nations) || [], byIso = {}, info = {};
    for (const n of B) { byIso[n.c] = n.num; info[n.num] = n; }
    const byName = {};
    for (const [num, r] of Object.entries(M)) byName[r.name] = num;
    const weight = (num) => {
      const n = info[num], g = G[num] || {}, pop = (n && n.pop) || g.pop || 0;
      if (!C[num] || !pop) return 0;
      const war = fighting(num) ? 0.3 : 1;                                       // fighting cuts flights, but big countries keep flying
      const wealth = Math.exp(-0.9 * ((n && n.feat && n.feat.pov) || 0));        // richer countries fly far more
      const sanc = ((M[num] && M[num].flags) || []).includes("sanctions") ? 0.3 : 1;
      return Math.pow(pop / 1e6, 0.85) * wealth * sanc * war;
    };
    const routes = [], seen = new Set();
    const add = (a, b, w, kind) => {
      if (!(w > 0)) return;
      const key = a.join() + "|" + b.join(); if (seen.has(key)) return; seen.add(key);
      const A = vec(a[0], a[1], 1), Bv = vec(b[0], b[1], 1), ang = A.angleTo(Bv);
      if (ang < 0.012) return;                                                     // under ~75 km: nobody flies that
      routes.push({ a: A, b: Bv, ang, w, kind, key });
    };
    const W = {}; for (const num of Object.keys(C)) W[num] = weight(num);
    for (const [num, w] of Object.entries(W)) {
      if (!w) continue;
      const cs = C[num];
      for (let i = 0; i < cs.length; i++) for (let j = i + 1; j < cs.length; j++)          // domestic
        add([cs[i][2], cs[i][1]], [cs[j][2], cs[j][1]], w * Math.sqrt(cs[i][3] * cs[j][3]) / 1e6 * 0.6, "dom");
      for (const iso of (info[num] && info[num].b) || []) {                                // neighbours
        const to = byIso[iso]; if (!to || !W[to] || to < num) continue;
        add([cs[0][2], cs[0][1]], [C[to][0][2], C[to][0][1]], Math.sqrt(w * W[to]) * 1.2, "near");
      }
      for (const pn of ((M[num] && M[num].partners) || []).slice(0, 4)) {                 // long-haul to trading partners
        const to = byName[pn]; if (!to || !W[to]) continue;
        add([cs[0][2], cs[0][1]], [C[to][0][2], C[to][0][1]], Math.sqrt(w * W[to]) * 1.6, "far");
      }
    }
    // remote parts of a country (Hawaii, Alaska, the Canaries): flights to its biggest cities and a few abroad
    for (const [num, lon, lat, people, busy, abroad] of REMOTE) {
      const w = W[num], cs = C[num]; if (!w || !cs) continue;
      for (const c of cs.slice(0, 4)) add([lon, lat], [c[2], c[1]], w * Math.sqrt(c[3] * people) / 1e6 * 0.6 * busy, "far");
      for (const to of abroad) if (W[to] && C[to]) add([lon, lat], [C[to][0][2], C[to][0][1]], Math.sqrt(w * W[to]) * 0.15 * busy, "far");
    }
    // overseas: the busiest countries linked across oceans and continents (New York-London, Los Angeles-Tokyo...)
    const hubs = Object.entries(W).filter(([, w]) => w > 0).sort((a, b) => b[1] - a[1]).slice(0, 45);
    for (let i = 0; i < hubs.length; i++) for (let j = i + 1; j < hubs.length; j++) {
      const [a, wa] = hubs[i], [b, wb] = hubs[j];
      if (!info[a] || !info[b] || info[a].region === info[b].region) continue;
      add([C[a][0][2], C[a][0][1]], [C[b][0][2], C[b][0][1]], Math.sqrt(wa * wb) * 0.5, "far");
    }
    // keep about a third of the planes on long-haul routes, so the oceans have traffic too
    const sum = (k) => routes.filter((r) => r.kind === k).reduce((a, r) => a + r.w, 0);
    const farW = sum("far"), restW = sum("dom") + sum("near");
    if (farW > 0 && restW > 0) { const f = (0.35 / 0.65) * restW / farW; for (const r of routes) if (r.kind === "far") r.w *= f; }
    planes = [];
    const wr = routes.reduce((a, r) => a + r.w, 0) || 1, nPlanes = Math.round(maxPlanes * Math.max(0.6, trade));
    let lines = 0;
    for (const r of routes) {
      const exact = (nPlanes * r.w) / wr, n = Math.floor(exact) + (Math.random() < exact % 1 ? 1 : 0);
      const speed = 0.012 + 0.02 * Math.min(1, r.ang);                                    // radians a second: long-haul cruises faster on screen
      for (let i = 0; i < n; i++) {
        const o = reuse(oldPlanes, r.key);
        const out = Math.random() < 0.5, fresh = old.size > 0;   // after the first time, new planes take off
        planes.push(o ? { ...o, r, retire: false } : { r, f: fresh ? (out ? 0 : 1) : Math.random(), dir: fresh ? (out ? 1 : -1) : (Math.random() < 0.5 ? 1 : -1), v: (speed / r.ang) * (0.85 + Math.random() * 0.3) });
      }
      if (r.kind === "far" && n && lines++ < 220) {
        const pts = []; const t = new THREE.Vector3();
        for (let k = 0; k <= 32; k++) { const f = k / 32; pts.push(slerp(r.a, r.b, f, t).clone().multiplyScalar(1.004 + 0.06 * Math.sin(Math.PI * f) * Math.min(1, r.ang))); }
        group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.06, depthWrite: false })));
      }
    }

    // ships at anchor and the lit terminals of the big ports (fewer waiting ships when trade is down)
    const still_ = [], quay = [];
    seeded = 1;                                                    // same spots every time
    for (const P of PORTS) {
      const n = Math.round(P.n * trade * (tier === "low" ? 0.5 : 1));
      for (let i = 0; i < n; i++) {
        const r = P.spread * Math.sqrt(rand()), a = rand() * Math.PI * 2;
        still_.push(vec(P.anchor[0] + (r * Math.cos(a)) / Math.cos(P.anchor[1] * D), P.anchor[1] + r * Math.sin(a), 1.00008));
      }
      const [w0, s0, e0, n0] = P.quay;
      for (let i = 0; i < 60; i++) quay.push(vec(w0 + rand() * (e0 - w0), s0 + rand() * (n0 - s0), 1.00005));
    }
    if (still_.length) group.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(still_), new THREE.PointsMaterial({ color: 0xffb547, size: tier === "epic" || tier === "high" ? 2.2 : 1.8, sizeAttenuation: false, transparent: true, opacity: 0.85 })));
    if (quay.length) group.add(new THREE.Points(new THREE.BufferGeometry().setFromPoints(quay), new THREE.PointsMaterial({ color: 0xfff1d0, size: 1.6, sizeAttenuation: false, transparent: true, opacity: 0.7, depthWrite: false })));

    for (const l of oldShips.values()) for (const q of l) if (!q.gone) ships.push({ ...q, retire: true });
    for (const l of oldPlanes.values()) for (const q of l) if (!q.gone) planes.push({ ...q, retire: true });
    pGeo = new THREE.BufferGeometry(); pGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(Math.max(1, planes.length) * 3), 3));
    sGeo = new THREE.BufferGeometry(); sGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(Math.max(1, ships.length) * 3), 3));
    const big = tier === "epic" || tier === "high";
    group.add(new THREE.Points(pGeo, new THREE.PointsMaterial({ color: 0xffffff, size: big ? 1.8 : 1.5, sizeAttenuation: false, transparent: true, opacity: 0.8 })));
    group.add(new THREE.Points(sGeo, new THREE.PointsMaterial({ color: 0xffb547, size: big ? 2.2 : 1.8, sizeAttenuation: false, transparent: true, opacity: 0.95 })));
    update(0);
  }

  const t = new THREE.Vector3();
  function update(dt) {
    if (!pGeo) return;
    const step = still ? 0 : dt;
    const pa = pGeo.attributes.position.array;
    planes.forEach((q, i) => {
      q.f += q.dir * q.v * step;
      if (q.gone) { pa[i * 3] = pa[i * 3 + 1] = pa[i * 3 + 2] = 0; return; }
      if (q.f > 1 || q.f < 0) { if (q.retire) { q.gone = true; return; } }
      if (q.f > 1) { q.f = 1; q.dir = -1; } else if (q.f < 0) { q.f = 0; q.dir = 1; }   // land, then fly back
      slerp(q.r.a, q.r.b, q.f, t).multiplyScalar(1.004 + 0.06 * Math.sin(Math.PI * q.f) * Math.min(1, q.r.ang));
      pa[i * 3] = t.x; pa[i * 3 + 1] = t.y; pa[i * 3 + 2] = t.z;
    });
    pGeo.attributes.position.needsUpdate = true;
    const sa = sGeo.attributes.position.array;
    ships.forEach((q, i) => {
      q.s += q.dir * q.v * step;
      if (q.gone) { sa[i * 3] = sa[i * 3 + 1] = sa[i * 3 + 2] = 0; return; }
      if ((q.s > q.p.len || q.s < 0) && q.retire) { q.gone = true; sa[i * 3] = sa[i * 3 + 1] = sa[i * 3 + 2] = 0; return; }
      if (q.s > q.p.len) { q.s = q.p.len; q.dir = -1; } else if (q.s < 0) { q.s = 0; q.dir = 1; }   // reach port, then sail back
      along(q.p, q.s, t);
      sa[i * 3] = t.x; sa[i * 3 + 1] = t.y; sa[i * 3 + 2] = t.z;
    });
    sGeo.attributes.position.needsUpdate = true;
  }

  if (data) setData(data);
  return { setData, update, dispose: () => { carried = { planes: planes.filter((q) => !q.gone), ships: ships.filter((q) => !q.gone) }; clear(); world.remove(group); } };
}
