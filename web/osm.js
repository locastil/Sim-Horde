// The real roads, from OpenStreetMap (served by OpenFreeMap), drawn on the globe itself: motorways from far out,
// then smaller roads as you zoom in, down to every street and its name. The simulated cars drive them, and at the
// closest zoom the simulated people walk their pavements. How many there are comes from the simulation (where its
// people live, how busy and how happy each country is).
import * as THREE from "/vendor/three.min.js";
import { surfaceR, GLSL as TERRAIN_GLSL, U as TERRAIN, addLift } from "/terrain.js";
import { SUN, NIGHT_GLSL } from "/sun.js";

const D = Math.PI / 180, R = 1.000035;
const START = 0.5, NAMES = 0.0009, PEOPLE_Z = 5, WALK_Z = 13;           // camera heights (earth radius = 1)
const BUDGET = { low: [1200, 120], medium: [3000, 300], high: [6000, 600], epic: [12000, 1000] };   // [people, cars] per tile
const CLASS = {                                              // colour, cars per km, drawn width weight
  motorway: [[1, 0.78, 0.45], 9], trunk: [[1, 0.78, 0.45], 7], primary: [[0.96, 0.88, 0.68], 5], secondary: [[0.9, 0.86, 0.74], 3.5],
  tertiary: [[0.7, 0.76, 0.88], 2.5], minor: [[0.6, 0.67, 0.8], 1.2], service: [[0.45, 0.52, 0.66], 0.4], track: [[0.4, 0.46, 0.56], 0], path: [[0.38, 0.44, 0.54], 0],
};

// ---- a small reader for Mapbox vector tiles (protobuf), only for the layers used here
function reader(buf) {
  let p = 0;
  const varint = () => { let r = 0, s = 1, b; do { b = buf[p++]; r += (b & 0x7f) * s; s *= 128; } while (b >= 128); return r; };
  return {
    get pos() { return p; }, set pos(v) { p = v; }, varint,
    bytes() { const n = varint(), o = p; p += n; return [o, p]; },
    str() { const [a, b] = this.bytes(); return new TextDecoder().decode(buf.subarray(a, b)); },
    skip(wt) { if (wt === 0) varint(); else if (wt === 1) p += 8; else if (wt === 2) { const n = varint(); p += n; } else if (wt === 5) p += 4; },
    f32() { const v = new DataView(buf.buffer, buf.byteOffset + p, 4).getFloat32(0, true); p += 4; return v; },
    f64() { const v = new DataView(buf.buffer, buf.byteOffset + p, 8).getFloat64(0, true); p += 8; return v; },
  };
}
const zz = (n) => (n % 2 ? -(n + 1) / 2 : n / 2);
export function decode(buf, want) {
  const r = reader(buf), layers = {};
  while (r.pos < buf.length) {
    const key = r.varint(), tag = key >> 3, wt = key & 7;
    if (tag !== 3) { r.skip(wt); continue; }
    const [a, b] = r.bytes(), save = r.pos;
    const L = { name: "", keys: [], values: [], feats: [], extent: 4096 };
    r.pos = a;
    while (r.pos < b) {                                       // the layer name comes first in practice, but don't rely on it
      const k = r.varint(), t = k >> 3, w = k & 7;
      if (t === 1) L.name = r.str();
      else if (t === 2) { const [fa, fb] = r.bytes(); L.feats.push([fa, fb]); }
      else if (t === 3) L.keys.push(r.str());
      else if (t === 4) {
        const [va, vb] = r.bytes(), sp = r.pos; r.pos = va; let v = null;
        while (r.pos < vb) { const kk = r.varint(), tt = kk >> 3; if (tt === 1) v = r.str(); else if (tt === 2) v = r.f32(); else if (tt === 3) v = r.f64(); else if (tt === 4 || tt === 5) v = r.varint(); else if (tt === 6) v = zz(r.varint()); else if (tt === 7) v = !!r.varint(); else r.skip(kk & 7); }
        L.values.push(v); r.pos = sp;
      } else if (t === 5) L.extent = r.varint();
      else r.skip(w);
    }
    r.pos = save;
    if (!want.includes(L.name)) continue;
    const out = [];
    for (const [fa, fb] of L.feats) {
      r.pos = fa; const props = {}; let type = 0, geom = null;
      while (r.pos < fb) {
        const k = r.varint(), t = k >> 3, w = k & 7;
        if (t === 2) { const [ta, tb] = r.bytes(), sp = r.pos; r.pos = ta; while (r.pos < tb) { const ki = r.varint(), vi = r.varint(); props[L.keys[ki]] = L.values[vi]; } r.pos = sp; }
        else if (t === 3) type = r.varint();
        else if (t === 4) { const [ga, gb] = r.bytes(), sp = r.pos; r.pos = ga; geom = []; while (r.pos < gb) geom.push(r.varint()); r.pos = sp; }
        else r.skip(w);
      }
      if (!(type === 2 || (type === 3 && (L.name === "landuse" || L.name === "building")) || (type === 1 && L.name === "poi")) || !geom) continue;   // lines, land-use areas, and places (bars, cafes...)
      const lines = []; let x = 0, y = 0, cur = null;
      for (let i = 0; i < geom.length;) {
        const c = geom[i++], id = c & 7, n = c >> 3;
        if (id === 1 || id === 2) for (let j = 0; j < n; j++) {
          x += zz(geom[i++]); y += zz(geom[i++]);
          if (id === 1) { cur = [x / L.extent, y / L.extent]; lines.push(cur); } else cur.push(x / L.extent, y / L.extent);
        }
      }
      out.push({ props, lines });
    }
    layers[L.name] = out;
  }
  return layers;
}


const tileX = (lon, z) => ((lon + 180) / 360) * (1 << z);
const tileY = (lat, z) => ((1 - Math.log(Math.tan(lat * D) + 1 / Math.cos(lat * D)) / Math.PI) / 2) * (1 << z);
const lonOf = (x, z) => (x / (1 << z)) * 360 - 180;
const latOf = (y, z) => Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / (1 << z)))) / D;
function put(arr, i, lon, lat) {
  const phi = (lon + 180) * D, la = lat * D, c = Math.cos(la);
  arr[i * 3] = -Math.cos(phi) * c * R; arr[i * 3 + 1] = Math.sin(la) * R; arr[i * 3 + 2] = Math.sin(phi) * c * R;
}
function rng(a) { return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
// a point s km along a road, and its direction; i is a hint for where to start looking
function at(rd, s, i = 1) {
  const c = rd.cum; i = Math.max(1, Math.min(c.length - 1, i));
  while (i < c.length - 1 && c[i] < s) i++;
  while (i > 1 && c[i - 1] > s) i--;
  const f = (s - c[i - 1]) / Math.max(1e-9, c[i] - c[i - 1]), p = rd.pts, a = (i - 1) * 2, b = i * 2;
  return [p[a] + (p[b] - p[a]) * f, p[a + 1] + (p[b + 1] - p[a + 1]) * f, (p[b] - p[a]) * Math.cos(p[a + 1] * D), p[b + 1] - p[a + 1], i];
}

// ---- a day in the life: where people are hour by hour, from home to work and out in the evening
// The clock is the real one (each place by its own local time), or a whole day played in a minute (the "Play a
// day" button). Weekday patterns, from the American Time Use Survey (BLS) and the European HETUS: most people leave
// home between 6 and 9, work about eight and a half hours, and on a weekday evening about one in eight goes out to
// eat, drink or see friends, mostly between 6 and 11 pm.
export const DAY = { utc: { value: 0 }, t: { value: 0 }, playing: false, played: 0, SPEED: 24 / 60 };
const nowUTC = () => { const d = new Date(); return d.getUTCHours() + d.getUTCMinutes() / 60 + d.getUTCSeconds() / 3600; };
export const localHour = (lon) => ((DAY.utc.value + lon / 15) % 24 + 24) % 24;
const WORK = ["commercial", "retail", "industrial", "hospital", "school", "university", "college", "kindergarten"];
const OUT_POI = ["bar", "beer", "restaurant", "fast_food", "cafe", "ice_cream", "pub", "nightclub", "cinema", "theatre"];
const STREET = (h) => (h < 5 ? 0.04 : h < 7 ? 0.17 : h < 9 ? 0.67 : h < 17 ? 1 : h < 20 ? 0.75 : h < 22 ? 0.33 : 0.1);    // out on the pavements, share of the busiest hour
const DRIVE = (h) => (h < 5 ? 0.075 : h < 7 ? 0.3 : h < 9.5 ? 1 : h < 16 ? 0.5 : h < 19 ? 1 : h < 22 ? 0.3 : 0.125);       // on the roads, share of rush hour
const gauss = (rnd) => Math.sqrt(-2 * Math.log(rnd() + 1e-9)) * Math.cos(6.2832 * rnd());
const DAY_GLSL = `
uniform float uUTC; uniform float uT;
attribute vec3 aWork; attribute vec3 aOut; attribute vec4 aSched; attribute vec4 aMeta;
varying float vAlpha;
float streetShare(float h) { return h < 5.0 ? 0.04 : h < 7.0 ? 0.17 : h < 9.0 ? 0.67 : h < 17.0 ? 1.0 : h < 20.0 ? 0.75 : h < 22.0 ? 0.33 : 0.1; }
`;
const DAY_VERTEX = `
  {
    float hl = mod(uUTC + (degrees(atan(position.z, -position.x)) - 180.0) / 15.0, 24.0);
    float va = aMeta.x, br = 1.0;
    if (aMeta.z > 0.5 && aMeta.z < 1.5) {
      float tr = 0.4, h = hl < 4.0 ? hl + 24.0 : hl;     // the day runs from 4 am, so a late night out counts as the same evening
      vec3 P = position;
      if (aSched.x >= 0.0) {
        if (h >= aSched.x && h < aSched.x + tr) { float f = (h - aSched.x) / tr; P = mix(position, aWork, f); va = mix(aMeta.x, aMeta.y, f); br = 1.7; }
        else if (h >= aSched.x + tr && h < aSched.y) { P = aWork; va = aMeta.y; br = 1.5; }
        else if (h >= aSched.y && h < aSched.y + tr) { float f = (h - aSched.y) / tr; P = mix(aWork, position, f); va = mix(aMeta.y, aMeta.x, f); br = 1.7; }
      }
      if (aSched.z >= 0.0) {
        if (h >= aSched.z && h < aSched.z + tr) { float f = (h - aSched.z) / tr; P = mix(position, aOut, f); va = mix(aMeta.x, 1.0, f); br = 1.7; }
        else if (h >= aSched.z + tr && h < aSched.w) { P = aOut; va = 1.0; br = 1.8; }
        else if (h >= aSched.w && h < aSched.w + tr) { float f = (h - aSched.w) / tr; P = mix(aOut, position, f); va = mix(1.0, aMeta.x, f); br = 1.7; }
      }
      transformed = normalize(P) * length(position);
    } else if (aMeta.z > 1.5) {                       // out on the pavement: up and down the street (aWork: the step; aSched.xy: phase, pace)
      va = step(aMeta.w, streetShare(hl));
      transformed = position + aWork * sin(uT * 0.35 * aSched.y + aSched.x);
    }
    vAlpha = va;
    #ifdef USE_COLOR
    vColor.rgb = min(vColor.rgb * br, vec3(1.0));
    #endif
  }
`;

// Each person's day in this tile: when they leave for work and where it is (a work area here, or out of the tile if
// there's none, so they fade away down the road), and whether they go out tonight (or on an errand by day) and where.
// People from elsewhere come in too: commuters to the tile's work areas, and evening visitors to its bars and
// restaurants, arriving from the tile's edge and leaving the same way.
function plan(walkers, rnd, x, y, z, jobs, outs, nHomeCells, cap) {
  const pt = (u, v) => [lonOf(x + u, z), latOf(y + v, z)];
  const cell = (c) => pt(((c & 255) + rnd()) / 256, ((c >> 8) + rnd()) / 256);
  const edge = () => { const s = (rnd() * 4) | 0, f = rnd(); return pt(s === 0 ? f : s === 1 ? 1 : s === 2 ? f : 0, s === 0 ? 0 : s === 1 ? f : s === 2 ? 1 : f); };
  const d2 = (a, lo, la) => (a[0] - lo) ** 2 + (a[1] - la) ** 2;
  const nearest = (lo, la, make, tries = 3) => { let best = null; for (let i = 0; i < tries; i++) { const c = make(); if (!best || d2(c, lo, la) < d2(best, lo, la)) best = c; } return best; };
  const outPick = () => outs.length ? (() => { const k = ((rnd() * outs.length / 2) | 0) * 2; return pt(outs[k] + (rnd() - 0.5) * 0.004, outs[k + 1] + (rnd() - 0.5) * 0.004); })()
    : jobs.length ? cell(jobs[(rnd() * jobs.length) | 0]) : null;   // no bars on the map here: the shopping streets
  const jobPick = () => cell(jobs[(rnd() * jobs.length) | 0]);
  const workDay = (d, lo, la, from) => {
    d.leave = Math.max(5, Math.min(10.5, 7.75 + 0.8 * gauss(rnd)));
    d.back = Math.max(d.leave + 4, Math.min(20, d.leave + 8.5 + 0.8 * gauss(rnd)));
    if (jobs.length) { d.work = nearest(lo, la, jobPick); d.vWork = 1; }
    else { d.work = nearest(lo, la, edge, 4); d.vWork = 0; }                 // works somewhere else: off down the road
  };
  const evening = (d, lo, la) => {
    const o = outPick(); if (!o) return;
    d.os = Math.max(17.5, Math.min(23, 19.3 + gauss(rnd))); if (d.back >= 0 && d.os < d.back + 0.5) d.os = d.back + 0.5;
    d.oe = Math.min(27.5, d.os + 1 + 2 * rnd()); d.out = o;
  };
  const residents = walkers.filter((w) => w.home);
  for (const w of residents) {
    const d = { leave: -1, back: -1, os: -1, oe: -1, vHome: 1, vWork: 1, work: null, out: null };
    const worker = rnd() < 0.45 * 0.85 * (w.war ? 0.55 : 1);                 // about 45% of people work, 85% of them on a given weekday
    if (worker) workDay(d, w.lo, w.la);
    if (rnd() < 0.12 * (w.war ? 0.3 : 1)) evening(d, w.lo, w.la);            // a weekday evening out
    else if (!worker && rnd() < 0.25) {                                       // or an errand by day
      const o = outPick(); if (o) { d.os = 10 + 5 * rnd(); d.oe = d.os + 0.75 + rnd(); d.out = o; }
    }
    w.day = d.leave >= 0 || d.os >= 0 ? d : null;                            // (people inherited from the tile above get a day planned here)
  }
  if (!residents.length) return;
  const like = () => residents[(rnd() * residents.length) | 0];
  // commuters coming in to this tile's work areas, and evening visitors to its bars and restaurants
  const jobShare = jobs.length / 65536, homeShare = nHomeCells / 65536;
  const nIn = Math.min(cap, Math.round(residents.length * 0.38 * Math.min(4, jobShare / Math.max(0.05, homeShare))));
  const nEve = Math.min(cap / 3, Math.round(Math.min(outs.length / 2 * 4, residents.length * 0.15)));
  for (let i = 0; i < nIn + nEve; i++) {
    const s = like(), [lo, la] = edge(), d = { leave: -1, back: -1, os: -1, oe: -1, vHome: 0, vWork: 1, work: null, out: null };
    if (i < nIn) { if (!jobs.length) break; d.leave = Math.max(5, Math.min(10.5, 7.75 + 0.8 * gauss(rnd))); d.back = Math.max(d.leave + 4, Math.min(20, d.leave + 8.5 + 0.8 * gauss(rnd))); d.work = jobPick(); }
    else evening(d, lo, la);
    if (d.leave < 0 && d.os < 0) continue;
    walkers.push({ lo, la, dx: 0, dy: 0, ph: 0, sp: 0, r: rnd(), m: s.m, war: s.war, home: false, visitor: true, c: s.m.map((v) => v * 0.85), day: d });
  }
}

// sim: { density(lon, lat) -> [people per km², nearest city {mood, war, iso}], vehicles(city) -> per 1,000 people or null, tex }
export function addOSM(world, tier, sim) {
  const group = new THREE.Group(); world.add(group);
  const [PB, CB] = BUDGET[tier] || BUDGET.medium;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const mats = new Map();                                    // zoom level -> its materials and how faded in it is
  // 3D buildings: each footprint raised to its height on the map, standing on the ground (the shaped ground where
  // the mountains are), see-through enough that the people inside still show
  // solid: drawn once per pixel with nothing behind them blended in (cheaper than see-through, and no flicker)
  const BLD_MAX = { low: 0, medium: 1500, high: 4000, epic: 8000 };    // buildings raised per tile, by quality
  const btiles = new Map(); let bInflight = 0;                       // building tiles: "z:x:y" -> { state, feats, mesh, lod, used }
  const bldMat = new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide, transparent: true, opacity: 0.4, depthWrite: false });   // see-through, one flat colour
  const bldRise = { value: 0 };                               // the buildings grow up out of the ground as you zoom in
  bldMat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, TERRAIN); sh.uniforms.bRise = bldRise;
    sh.vertexShader = TERRAIN_GLSL + "attribute float aH; uniform float bRise;\n" + sh.vertexShader.replace("#include <begin_vertex>", `#include <begin_vertex>
  { vec3 t = terrainAt(position); float w = tLift > 0.0 ? t.z : 0.0;
    float th = w > 0.0 ? groundH(t.xy) * tLift : 0.0;
    transformed = normalize(position) * (mix(${R.toFixed(6)}, GROUND + th + 0.000005, w) + 0.0000005 + aH * bRise); }`);
  };
  bldMat.customProgramCacheKey = () => "osm-buildings";
  function dayMaterial(m) {
    m.onBeforeCompile = (sh) => {
      sh.uniforms.uUTC = DAY.utc; sh.uniforms.uT = DAY.t;
      sh.vertexShader = DAY_GLSL + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n" + DAY_VERTEX);   // (after the colour, which points set first)
      sh.fragmentShader = "varying float vAlpha;\n" + sh.fragmentShader.replace("#include <color_fragment>", "#include <color_fragment>\n  diffuseColor.a *= vAlpha;");
    };
    m.customProgramCacheKey = () => "osm-day";
    return m;
  }
  // on the night side, traffic glows: headlights and tail-lights grow into soft halos and burn brighter, so the
  // freeways show as rivers of light (by day they stay small, plain dots)
  function nightGlow(m) {
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, SUN);
      sh.vertexShader = NIGHT_GLSL + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vSunP = position;")
        .replace("gl_PointSize = size;", "gl_PointSize = size * (1.0 + 1.1 * sunNight(position));");
      sh.fragmentShader = NIGHT_GLSL + sh.fragmentShader.replace("#include <color_fragment>",
        "#include <color_fragment>\n  { float nt = sunNight(vSunP); diffuseColor.rgb *= 1.0 + 0.9 * nt; diffuseColor.a = min(1.0, diffuseColor.a * (1.0 + 0.5 * nt)); }");
    };
    m.customProgramCacheKey = () => "osm-car-night";
    return m;
  }
  const matsFor = (z) => {
    if (!mats.has(z)) mats.set(z, { op: 0,
      line: new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0, depthWrite: false }),
      people: dayMaterial(new THREE.PointsMaterial({ size: z < 13 ? 4.4 : 4.8, sizeAttenuation: false, map: sim.tex, vertexColors: true, transparent: true, opacity: 0, depthWrite: false })),
      car: nightGlow(new THREE.PointsMaterial({ size: z >= 12 ? 5.2 : 4.4, sizeAttenuation: false, map: sim.tex, vertexColors: true, transparent: true, opacity: 0, depthWrite: false })) });
    const M = mats.get(z);
    if (!M.lifted) { M.lifted = true; [M.line, M.people, M.car].forEach(addLift); }   // onto the raised ground from the start (see people.js)
    return M;
  };
  let template = null, t = 0, credit = null, shown = null;   // shown: the zoom level whose tiles are all in
  const tiles = new Map();                                   // "z:x:y" -> { state, objs, ... }
  window.simhordeStreets = () => [...tiles.values()].map((T) => [T.z, T.state, T.walkers && T.walkers.length, T.drivers && T.drivers.length]);   // for checking
  fetch("https://tiles.openfreemap.org/planet").then((r) => r.json()).then((j) => (template = j.tiles[0])).catch(() => {});

  // a few downloads at a time, nearest first; a tile that fails is tried again a little later
  let inflight = 0; const queue = [];
  function pump() {
    while (inflight < 6 && queue.length) {
      const [T, z, x, y] = queue.shift();
      if (T.used < t - 2) { T.state = "skipped"; continue; }          // scrolled away before its turn
      inflight++; fetchTile(T, z, x, y);
    }
  }
  function load(z, x, y, T) {
    T = T || { z, used: t }; T.state = "loading";
    tiles.set(z + ":" + x + ":" + y, T);
    queue.push([T, z, x, y]); pump();
  }
  function fetchTile(T, z, x, y) {
    const n = 1 << z, xx = ((x % n) + n) % n;
    fetch(template.replace("{z}", z).replace("{x}", xx).replace("{y}", y)).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
      .then((ab) => build(T, z, x, y, decode(new Uint8Array(ab), z >= 14 ? ["transportation", "transportation_name", "landuse", "building", "poi"] : z >= WALK_Z ? ["transportation", "landuse", "building", "poi"] : ["transportation", "landuse"])))
      .catch(() => { T.state = "failed"; T.failedAt = t; })
      .finally(() => { inflight--; pump(); });
  }

  function build(T, z, x, y, L) {
    const M = matsFor(z), LL = (u, v) => [lonOf(x + u, z), latOf(y + v, z)];
    const segs = [], rgb = [], roads = [];
    let totalLen = 0;
    for (const f of L.transportation || []) {
      const cls = f.props.class, C = CLASS[cls];
      if (!C || f.props.brunnel === "tunnel") continue;
      for (const line of f.lines) {
        const pts = []; for (let i = 0; i < line.length; i += 2) pts.push(...LL(line[i], line[i + 1]));
        let len = 0; const cum = [0];
        for (let i = 2; i < pts.length; i += 2) {
          len += Math.hypot((pts[i] - pts[i - 2]) * 111.32 * Math.cos(pts[i + 1] * D), (pts[i + 1] - pts[i - 1]) * 110.57); cum.push(len);
          segs.push(pts[i - 2], pts[i - 1], pts[i], pts[i + 1]); rgb.push(C[0]);
        }
        if (len <= 0) continue;
        roads.push({ pts, cum, len, cls, cars: C[1] }); totalLen += len;
      }
    }
    // the buildings themselves, closest in: faint outlines of the map's real footprints, so the structures show
    // whoever is in them (offices empty at night, homes by day)
    if (z >= 14) for (const f of L.building || []) for (const ring of f.lines) {
      for (let i = 2; i < ring.length; i += 2) {
        const [a0, b0] = LL(ring[i - 2], ring[i - 1]), [a1, b1] = LL(ring[i], ring[i + 1]);
        segs.push(a0, b0, a1, b1); rgb.push([0.34, 0.39, 0.5]);
      }
      if (ring.length > 4) { const [a0, b0] = LL(ring[ring.length - 2], ring[ring.length - 1]), [a1, b1] = LL(ring[0], ring[1]); segs.push(a0, b0, a1, b1); rgb.push([0.34, 0.39, 0.5]); }
    }
    const P = new Float32Array(segs.length / 4 * 6), Cc = new Float32Array(segs.length / 4 * 6);
    for (let k = 0; k < segs.length / 4; k++) {
      put(P, k * 2, segs[k * 4], segs[k * 4 + 1]); put(P, k * 2 + 1, segs[k * 4 + 2], segs[k * 4 + 3]);
      Cc.set(rgb[k], k * 6); Cc.set(rgb[k], k * 6 + 3);
    }
    const lg = new THREE.BufferGeometry(); lg.setAttribute("position", new THREE.BufferAttribute(P, 3)); lg.setAttribute("color", new THREE.BufferAttribute(Cc, 3));
    const lines = new THREE.LineSegments(lg, M.line); lines.frustumCulled = false; lines.renderOrder = 1;

    const rnd = rng(z * 7919 + x * 92821 + y * 68917), lon0 = lonOf(x, z), lat0 = latOf(y + 1, z), lon1 = lonOf(x + 1, z), lat1 = latOf(y, z);
    const walkers = [], drivers = [];
    let ppd = null, cpd = 1;
    // how many people live in this tile, by the simulation, and the local time of day there
    const area = (lon1 - lon0) * 111.32 * Math.cos(((lat0 + lat1) / 2) * D) * (lat1 - lat0) * 110.57;
    let dsum = 0, dmax = 1;
    for (let a = 0; a < 4; a++) for (let b = 0; b < 4; b++) { const dd = sim.density(lon0 + (a + 0.5) * (lon1 - lon0) / 4, lat0 + (b + 0.5) * (lat1 - lat0) / 4)[0]; dsum += dd; dmax = Math.max(dmax, dd); }
    const people = (dsum / 16) * area;
    T.lonC = (lon0 + lon1) / 2;                                   // for the local time of day (the day clock)
    // where people live: the map's residential areas, drawn into a small mask for this tile
    const homes = [], mask = new Uint8Array(65536);                                        // mask cells (0..255 x 0..255) that are residential
    const jobs = [], jobMask = new Uint8Array(65536);                                      // cells where people work: offices, shops, industry, schools, hospitals
    if (z >= PEOPLE_Z) {
      const N = 256;
      const paint = (areas) => {
        const cv = document.createElement("canvas"); cv.width = cv.height = N;
        const g = cv.getContext("2d", { willReadFrequently: true }); g.fillStyle = "#fff"; g.beginPath();
        for (const f of areas)
          for (const ring of f.lines) { g.moveTo(ring[0] * N, ring[1] * N); for (let i = 2; i < ring.length; i += 2) g.lineTo(ring[i] * N, ring[i + 1] * N); g.closePath(); }
        g.fill("evenodd");
        return g.getImageData(0, 0, N, N).data;
      };
      const wk = paint((L.landuse || []).filter((f) => WORK.includes(f.props.class)));
      for (let i = 0; i < N * N; i++) if (wk[i * 4 + 3] > 127) { jobs.push(i); jobMask[i] = 1; }
      // close up, people are inside the buildings themselves (not the ones in work areas); further out, anywhere in a residential area
      const areas = (L.building || []).length > 20 ? L.building : (L.landuse || []).filter((f) => ["residential", "suburb", "quarter", "neighbourhood"].includes(f.props.class));
      const px = paint(areas), useB = (L.building || []).length > 20;
      for (let i = 0; i < N * N; i++) if (px[i * 4 + 3] > 127 && !(useB && jobMask[i])) { homes.push(i); mask[i] = 1; }
    }
    // places to go out: bars, pubs, restaurants, cafes, cinemas (close up, from the map); further out, the shopping streets
    const outs = [];
    for (const f of L.poi || []) if (OUT_POI.includes(f.props.class) || OUT_POI.includes(f.props.subclass)) for (const pt of f.lines) outs.push(pt[0], pt[1]);
    // the simulation's people: most at home in those areas, a share out on the pavements close up (more by day
    // than at night). Where the map has no residential areas, homes go just off the roads instead.
    // One set of people at every distance: a tile keeps the dots of the tile above it that fall inside it (and
    // still sit in a home), then adds new ones between them. Zooming in, the glow you saw from far out splits
    // into the dots it was made of instead of being swapped for different ones.
    if (z >= PEOPLE_Z) {
      // one ratio for every tile at this zoom (planned for 2,000 people per km², with room for three times that in the busiest places), so more
      // dots always means more people, and each dot stands for fewer people the closer you zoom
      // people per dot, planned so that up to about 6,000 people per km² (a dense city; 18,000 close up with 3x the
      // budget) is drawn in proportion: before, anything over 2,000 hit the cap and every city looked equally full
      ppd = Math.max(1, Math.ceil((6000 * area) / PB));
      const close = z >= WALK_Z, outShare = !close ? 0 : 0.12;   // out on the pavements at the busiest hour; the day clock shows the right share
      const nP = Math.min(Math.round(PB * 3), Math.round(people / ppd)), nOut = Math.round(nP * outShare);   // in proportion up to about 18,000 per km²
      const pick = () => { let r = rnd() * totalLen; for (const rd of roads) if ((r -= rd.len) <= 0) return rd; return roads[roads.length - 1]; };
      const inBuildings = (L.building || []).length > 20, maskShare = homes.length / 65536;
      // the towns whose people reach this tile, looked up once
      const cLon = (lon0 + lon1) / 2, cLat = (lat0 + lat1) / 2, half = Math.hypot((lon1 - lon0) * 111.32 * Math.cos(cLat * D), (lat1 - lat0) * 110.57) / 2;
      const near = sim.near(cLon, cLat, half + (sim.grid && sim.grid() ? 60 : 160));
      const cs = sim.grid && sim.grid() ? near                     // with the population grid, any nearby town lends its country
        : near.filter((c) => Math.hypot((c.lon - cLon) * 111.32 * Math.cos(cLat * D), (c.lat - cLat) * 110.57) < half + 3 * c.s2);
      // far out, follow the towns' people exactly (as the lights from space do); close up, where the map marks
      // homes, a little of everyone everywhere on top, since the map already says where homes are
      const floor = z < 9 ? 0 : 50;
      const keep = (lo, la) => { const [d, ct] = sim.densityIn(cs, lo, la); return ct && ct.land(lo, la) && rnd() * (dmax * 1.1 + floor) <= d + floor ? ct : null; };
      const cellOf = (lo, la) => { const u = tileX(lo, z) - x, v = tileY(la, z) - y; return Math.min(255, (v * 256) | 0) * 256 + Math.min(255, (u * 256) | 0); };
      let outCount = 0;
      const add = (w, home) => { w.home = home; if (!home) outCount++; walkers.push(w); };
      // inherited from the tile above
      const up = tiles.get((z - 1) + ":" + (x >> 1) + ":" + (y >> 1));
      if (up && up.walkers) for (const w of up.walkers) {
        if (!w.home || w.lo < lon0 || w.lo >= lon1 || w.la < lat0 || w.la >= lat1) continue;
        // a dot from the tile above stays unless the map shows it's in a work area (an office park, a mall, a factory).
        // Before Dec 12, 2026 it also had to land inside a mapped home (a residential area, or close up a building) and,
        // where the map marks no homes, was always dropped from zoom 9 in: places where OpenStreetMap has few residential
        // areas (Upland, much of the Inland Empire) got a new random set of dots at every zoom step, so they blinked as you
        // zoomed in, while Los Angeles, mapped in detail, kept its dots. New dots still go into the mapped homes.
        if (jobMask[cellOf(w.lo, w.la)]) continue;
        add({ ...w }, true);
        if (walkers.length >= nP - nOut) break;
      }
      // and new ones
      for (let tries = 0; walkers.length < nP && tries < nP * 10; tries++) {
        const home = outCount >= nOut;
        let lo, la, dx = 0, dy = 0, ct;
        if (home && z < 9) {                                 // far out: wherever the simulation's people live, like the lights from space
          lo = lonOf(x + rnd(), z); la = latOf(y + rnd(), z);
          if (!(ct = keep(lo, la))) continue;
        } else if (home && homes.length && (inBuildings || rnd() < Math.min(1, maskShare / 0.25))) {   // a home in a building or residential area
          const c = homes[(rnd() * homes.length) | 0], u = ((c & 255) + rnd()) / 256, v = ((c >> 8) + rnd()) / 256;
          lo = lonOf(x + u, z); la = latOf(y + v, z);
          if (!(ct = keep(lo, la))) continue;
        } else if (roads.length) {                           // out on a pavement, or a home along a road where the map marks none
          const rd = pick(); if (rd.cls === "motorway" || rd.cls === "trunk") continue;
          [lo, la, dx, dy] = at(rd, rnd() * rd.len);
          if (!(ct = keep(lo, la))) continue;
          const side = (rnd() < 0.5 ? -1 : 1) * (home ? 0.02 + rnd() * 0.05 : 0.009), nl = Math.hypot(dx, dy) || 1;
          dx /= nl; dy /= nl; lo -= (dy * side) / (111.32 * Math.cos(la * D)); la += (dx * side) / 110.57;
        } else continue;
        add({ lo, la, dx, dy, ph: rnd() * 6.28, sp: home ? 0 : 0.3 + rnd(), r: rnd(), m: ct.mood, war: ct.war }, home);
      }
      // colours for this distance: home lights soft close up, brighter from far out so towns glow
      for (const w of walkers) {
        const b = (w.home ? (close ? 0.42 + 0.18 * w.r : 0.75 + 0.25 * w.r) : 0.8 + 0.2 * w.r) * (w.war ? 0.45 : 1);
        w.c = w.m.map((v) => v * b);
      }
      if (z >= 9) plan(walkers, rnd, x, y, z, jobs, outs, homes.length, PB);
    }
    // cars: as many as are really on the road at this hour for this many people (a few in a hundred at rush hour,
    // almost none at night, about 1.3 people a car), on the same scale as the people dots when they show
    if (roads.length) {
      const driving = 0.04;                                         // rush hour; the day clock shows the right share (DRIVE)
      const weight = roads.map((rd) => { if (!rd.cars) return 0; const m = at(rd, rd.len / 2), [d, ct] = sim.density(m[0], m[1]); rd.war = ct && ct.war; return rd.len * rd.cars * (0.3 + Math.min(1, Math.sqrt(d / 800))) * (rd.war ? 0.3 : 1); });
      const wsum = weight.reduce((a, b) => a + b, 0) || 1, spd = z >= 12 ? 1 : Math.pow(2, 12 - z) * 0.6;   // faster when far out, so you can see them move
      // scaled by how many vehicles people there own (the driving shares above are for about 600 per 1,000 people)
      const [, here] = sim.density((lon0 + lon1) / 2, (lat0 + lat1) / 2), owned = sim.vehicles(here);
      const cars = ((people * driving) / 1.3) * Math.min(1.5, (owned == null ? 150 : owned) / 600);
      cpd = ppd || Math.max(1, Math.ceil(cars / CB));
      const total = cars / cpd;
      roads.forEach((rd, k) => {
        const m = Math.floor((total * weight[k]) / wsum + rnd());
        for (let i = 0; i < m; i++) drivers.push({ rd, s: rnd() * rd.len, i: 1, v: (rd.cars > 4 ? 0.09 : 0.05) * spd * (0.7 + rnd() * 0.6) * (i % 2 ? -1 : 1), tail: i % 2, r: rnd() });
      });
    }
    const pg = new THREE.BufferGeometry(), pc = new Float32Array(walkers.length * 3), pp = new Float32Array(walkers.length * 3);
    const aW = new Float32Array(walkers.length * 3), aO = new Float32Array(walkers.length * 3), aS = new Float32Array(walkers.length * 4), aM = new Float32Array(walkers.length * 4);
    walkers.forEach((w, i) => {
      pc.set(w.c, i * 3); put(pp, i, w.lo, w.la);
      const d = w.day, walking = !d && !w.home;
      if (d && d.work) put(aW, i, d.work[0], d.work[1]);
      else if (walking) {                              // 6 m either way along the street, as a step on the globe
        const phi = (w.lo + 180) * D, la = w.la * D, k = (0.006 / 6371) * R;
        const ex = Math.sin(phi), ez = Math.cos(phi), nx = Math.cos(phi) * Math.sin(la), ny = Math.cos(la), nz = -Math.sin(phi) * Math.sin(la);
        aW[i * 3] = (ex * w.dx + nx * w.dy) * k; aW[i * 3 + 1] = (ny * w.dy) * k; aW[i * 3 + 2] = (ez * w.dx + nz * w.dy) * k;
      } else aW.set(pp.subarray(i * 3, i * 3 + 3), i * 3);
      if (d && d.out) put(aO, i, d.out[0], d.out[1]); else aO.set(pp.subarray(i * 3, i * 3 + 3), i * 3);
      aS.set(d ? [d.leave, d.back, d.os, d.oe] : walking ? [w.ph || 0, w.sp || 0, -1, -1] : [-1, -1, -1, -1], i * 4);
      aM.set([d ? d.vHome : 1, d ? d.vWork : 1, d ? 1 : w.home ? 0 : 2, w.r || 0], i * 4);
    });
    const movers = walkers.map((w, i) => (w.sp ? i : -1)).filter((i) => i >= 0);
    pg.setAttribute("position", new THREE.BufferAttribute(pp, 3)); pg.setAttribute("color", new THREE.BufferAttribute(pc, 3));
    pg.setAttribute("aWork", new THREE.BufferAttribute(aW, 3)); pg.setAttribute("aOut", new THREE.BufferAttribute(aO, 3));
    pg.setAttribute("aSched", new THREE.BufferAttribute(aS, 4)); pg.setAttribute("aMeta", new THREE.BufferAttribute(aM, 4));
    const ppts = new THREE.Points(pg, M.people); ppts.frustumCulled = false; ppts.renderOrder = 2;
    const cg = new THREE.BufferGeometry();
    cg.setAttribute("position", new THREE.BufferAttribute(new Float32Array(drivers.length * 3), 3)); cg.setAttribute("color", new THREE.BufferAttribute(new Float32Array(drivers.length * 3), 3));
    const cpts = new THREE.Points(cg, M.car); cpts.frustumCulled = false; cpts.renderOrder = 3;

    // street names, closest zoom only: one label per named street, at the middle of its longest piece
    const named = new Map();
    for (const f of L.transportation_name || []) {
      const name = f.props["name:latin"] || f.props.name; if (!name || f.props.class === "path") continue;
      for (const line of f.lines) {
        const pts = []; for (let i = 0; i < line.length; i += 2) pts.push(...LL(line[i], line[i + 1]));
        let len = 0; for (let i = 2; i < pts.length; i += 2) len += Math.hypot((pts[i] - pts[i - 2]) * Math.cos(pts[i + 1] * D), pts[i + 1] - pts[i - 1]);
        const prev = named.get(name);
        if (!prev || prev.len < len) named.set(name, { name, pts, len, major: ["motorway", "trunk", "primary", "secondary"].includes(f.props.class) });
      }
    }
    const objs = [lines, ppts, cpts];
    // buildings are raised later, only for the tiles near the middle of the view, a few milliseconds a frame
    // (buildings come from their own tiles: see the building loader below)
    for (const o of objs) { o.visible = false; group.add(o); }
    Object.assign(T, { state: "ready", objs, walkers, movers, drivers, names: [...named.values()], ppd, cpd });
  }
  const FLAT = [0.72, 0.78, 0.9];
  // walls and a roof for each footprint (up to 3,000 a tile); heights from the map (render_height), or about two
  // storeys where it has none; one and a half times real height so they read from above. Walls are shaded by which
  // way they face (light from the north-west, like the hills), roofs a little lighter.
  function buildings(feats, LL, minH = 0, cap = BLD_MAX[tier]) {
    const pos = [], col = [], hh = [], H = 1.5 / 6371000, L0 = [-0.7071, 0.7071];
    let n = 0;
    const vtx = (lo, la, h, c) => { const phi = (lo + 180) * D, a = la * D, k = Math.cos(a); pos.push(-Math.cos(phi) * k, Math.sin(a), Math.sin(phi) * k); hh.push(h); col.push(c[0], c[1], c[2]); };
    // the biggest first: by height where the map gives one (from zoom 14), otherwise by footprint (zoom 13 has no heights)
    const size = (f) => { const h = Number(f.props.render_height); if (h) return h * 1e6; const r = f.lines[0] || []; let a = 0; for (let i = 2; i < r.length; i += 2) a += r[i - 2] * r[i + 1] - r[i] * r[i - 1]; return Math.abs(a) * 1e6; };
    const order = feats.map((f) => [f, size(f)]).filter(([f]) => !minH || !Number(f.props.render_height) || Number(f.props.render_height) >= minH).sort((a, b) => b[1] - a[1]);
    for (const [f] of order) {
      if (n++ > cap) break;
      const top = Math.max(3, Math.min(400, Number(f.props.render_height) || 7)) * H, bot = Math.max(0, Math.min(390, Number(f.props.render_min_height) || 0)) * H;
      for (const ring of f.lines) {
        if (ring.length < 6) continue;
        const pts = []; for (let i = 0; i < ring.length; i += 2) pts.push(LL(ring[i], ring[i + 1]));
        const m = pts.length;
        for (let i = 0; i < m; i++) {
          const [a0, b0] = pts[i], [a1, b1] = pts[(i + 1) % m];
          const ex = (a1 - a0) * Math.cos(b0 * D), ey = b1 - b0, el = Math.hypot(ex, ey) || 1;
          const c = FLAT;
          vtx(a0, b0, bot, c); vtx(a1, b1, bot, c); vtx(a1, b1, top, c);
          vtx(a0, b0, bot, c); vtx(a1, b1, top, c); vtx(a0, b0, top, c);
        }
        const tri = THREE.ShapeUtils.triangulateShape(pts.map(([x, y]) => new THREE.Vector2(x * Math.cos(y * D), y)), []);
        const rc = FLAT;
        for (const t of tri) for (const k of t) vtx(pts[k][0], pts[k][1], top, rc);
      }
    }
    if (!pos.length) return null;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(col, 3));
    g.setAttribute("aH", new THREE.Float32BufferAttribute(hh, 1));
    g.computeBoundingSphere();
    const mesh = new THREE.Mesh(g, bldMat); mesh.renderOrder = 4; mesh.userData.noLift = true;   // skipped when off screen; over the people, who show through
    return mesh;
  }
  function drop(T) { if (T.objs) for (const o of T.objs) { group.remove(o); o.geometry.dispose(); } }

  // the tile zoom that puts about five tiles across the view
  const zoomFor = (lat, halfKm, aspect) => Math.max(5, Math.min(14, Math.floor(Math.log2((40075 * Math.cos(lat * D) * 5) / (2.5 * halfKm * Math.max(1, aspect))))));
  function cover(z, lon, lat, halfKm, aspect) {
    const dLat = (halfKm * 1.25) / 110.57, dLon = (halfKm * aspect * 1.25) / (111.32 * Math.max(0.1, Math.cos(lat * D)));
    const x0 = Math.floor(tileX(lon - dLon, z)), x1 = Math.floor(tileX(lon + dLon, z));
    const y0 = Math.max(0, Math.floor(tileY(Math.min(85, lat + dLat), z))), y1 = Math.min((1 << z) - 1, Math.floor(tileY(Math.max(-85, lat - dLat), z)));
    // nearest the middle first. (Before Dec 12, 2026 the list was cut at 48 tiles in column order, so the easternmost
    // columns fell off whenever the count passed 48 and came back when it dropped: zooming in, whole strips of dots on
    // the east side of the view blinked on and off, Upland among them, while Los Angeles further west stayed.)
    const cx = tileX(lon, z), cy = tileY(lat, z), out = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([x, y, Math.hypot(x + 0.5 - cx, y + 0.5 - cy)]);
    return out.sort((a, b) => a[2] - b[2]).map(([x, y]) => [x, y]);
  }

  // the ground a tilted view sees: a strip from just behind the point below out toward the horizon, as wide as
  // the view, nearest tiles first (so what's close is always there), up to 64 tiles
  function ahead(z, lon, lat, halfKm, aspect, { far, near, H }) {
    const kx = 111.32 * Math.max(0.1, Math.cos(lat * D)), ky = 110.57, fe = Math.sin(H), fn = Math.cos(H);
    const wide = halfKm * Math.max(1, aspect) * 1.3, reach = Math.max(far, halfKm * 1.3), back = Math.min(-halfKm * 1.3, near);
    const corners = [[back, -wide], [back, wide], [reach, -wide - reach * 0.6], [reach, wide + reach * 0.6]].map(([f, s]) => [lon + (f * fe + s * fn) / kx, lat + (f * fn - s * fe) / ky]);
    const los = corners.map((c) => c[0]), las = corners.map((c) => Math.max(-85, Math.min(85, c[1])));
    const x0 = Math.floor(tileX(Math.min(...los), z)), x1 = Math.floor(tileX(Math.max(...los), z));
    const y0 = Math.max(0, Math.floor(tileY(Math.max(...las), z))), y1 = Math.min((1 << z) - 1, Math.floor(tileY(Math.min(...las), z)));
    const n = 1 << z, out = [];
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) {
      const clo = ((x + 0.5) / n) * 360 - 180, cla = Math.atan(Math.sinh(Math.PI * (1 - (2 * (y + 0.5)) / n))) * 180 / Math.PI;
      const de = (clo - lon) * kx, dn = (cla - lat) * ky, f = de * fe + dn * fn, s = Math.abs(de * fn - dn * fe);
      const tile = (40075 * Math.cos(lat * D)) / n;
      if (f < back - tile || f > reach + tile || s > wide + Math.max(0, f) * 0.6 + tile) continue;
      out.push([x, y, Math.hypot(f * 0.8, s)]);
    }
    return out.sort((a, b) => a[2] - b[2]).slice(0, 64).map(([x, y]) => [x, y]);
  }
  const v = new THREE.Vector3(), v2 = new THREE.Vector3(), pool = [];
  // returns how far the real people have taken over from the simulated dots (0 to 1)
  let near = 0, carTurn = 0;
  function update(dt, lon, lat, alt, aspect, camera, box) {
    t += dt; if (!still) DAY.t.value = t;
    if (DAY.playing) { DAY.utc.value += dt * DAY.SPEED; DAY.played += dt * DAY.SPEED; if (DAY.played >= 24) { DAY.playing = false; DAY.played = 0; } }
    else DAY.utc.value = nowUTC();
    const on = alt < START && template;
    group.visible = !!on;
    if (!on) { if (box) box.hidden = true; return 0; }
    const halfKm = alt * 6371 * Math.tan(16 * D);
    // tilted (globe.js puts pitch and heading on the camera): one zoom finer than fits, nearest tiles first,
    // reaching out ahead toward the horizon as far as the tile budget goes
    const P = camera && camera.userData.pitch || 0, H = camera && camera.userData.heading || 0;
    const z = P > 0.05 ? Math.max(5, zoomFor(lat, halfKm * 1.6, aspect)) : zoomFor(lat, halfKm, aspect);
    const view = P > 0.05 ? { far: alt * 6371 * Math.tan(Math.min(1.3, P + 0.3)), near: alt * 6371 * Math.tan(Math.max(-0.3, P - 0.3)), H } : null;
    const coverV = (zz) => view ? ahead(zz, lon, lat, halfKm, aspect, view) : cover(zz, lon, lat, halfKm, aspect);
    // load this zoom's tiles; keep showing the last complete zoom until they're all in, then fade across
    // the nearest 48 are loaded; any further one already loaded stays on screen too, so the edges don't come and go
    const all = coverV(z), need = all.slice(0, 48);
    for (const [x, y] of all.slice(48)) { const T = tiles.get(z + ":" + x + ":" + y); if (T) T.used = t; }
    let ready = 0, nearReady = 0;
    const nearN = view ? Math.ceil(need.length * 0.4) : need.length;   // tilted: the nearest tiles are enough to switch over
    for (const [i, [x, y]] of need.entries()) { const k = z + ":" + x + ":" + y; let T = tiles.get(k); if (!T) { load(z, x, y); T = tiles.get(k); }
      T.used = t;
      if (T.state === "skipped" || (T.state === "failed" && t - T.failedAt > 4 && (T.tries = (T.tries || 0) + 1) < 4)) load(z, x, y, T);
      if (T.state !== "loading") { ready++; if (i < nearN) nearReady++; } }
    if (ready === need.length || nearReady === nearN) shown = z;
    const keep = shown != null && shown !== z ? coverV(shown) : [];
    for (const [x, y] of keep) { const T = tiles.get(shown + ":" + x + ":" + y); if (T) T.used = t; }
    const fadeIn = Math.min(1, (START - alt) / (START * 0.3));
    // street-level people only take over close in; further out the globe-wide dots carry the density
    // (spread over a wide stretch of heights, by ratio, so one notch of the scroll wheel moves it only a little: it used
    // to go from none to all between 50 and 25 km, and each notch swapped a third of the dots at once)
    { const u = Math.max(0, Math.min(1, Math.log(0.016 / Math.max(1e-6, alt)) / Math.log(0.016 / 0.0025))); near = u * u * (3 - 2 * u); }
    // traffic shows from much higher: streams of cars along the highways from about 380 km up, full by 190 km
    const carsOn = Math.max(near, Math.min(1, (0.06 - alt) / 0.03));
    for (const [zz, M] of mats) {
      M.op += ((zz === shown ? 1 : 0) - M.op) * Math.min(1, dt * 4);
      const o = M.op * fadeIn; M.line.opacity = 0.85 * o; M.people.opacity = 0.95 * o * near; M.car.opacity = o * carsOn;
    }
    // ---- buildings, from their own map tiles (the map carries them from zoom 13 in), around the middle of the view,
    // from as high as about 75 km up: from up high the tallest ones in a wide circle, closer in every building nearby
    const bldOn = alt < 0.012 && template && BLD_MAX[tier] > 0;
    // they rise as you come in; seen from high up they stand up to three times as tall, so they still read
    bldRise.value += ((bldOn ? Math.min(1, (0.012 - alt) / 0.004) * (1 + 2 * Math.max(0, Math.min(1, (alt - 0.0015) / 0.008))) : 0) - bldRise.value) * Math.min(1, dt * 4);
    if (bldOn) {
      const bz = alt < 0.002 ? 14 : 13, minH = alt < 0.002 ? 0 : Math.min(60, Math.max(0, (alt - 0.002) * 6000)), lod = `${bz}:${Math.round(minH / 10)}`;
      const reach = Math.max(4, Math.min(14, alt * 6371 * 0.5)), kx = 111.32 * Math.cos(lat * D);
      const n2 = 1 << bz, cx = tileX(lon, bz), cy = tileY(lat, bz), span = Math.ceil(reach / ((40075 * Math.cos(lat * D)) / n2));
      const want = [];
      for (let x = Math.floor(cx) - span; x <= Math.floor(cx) + span; x++) for (let y = Math.floor(cy) - span; y <= Math.floor(cy) + span; y++) {
        if (y < 0 || y >= n2) continue;
        const d = Math.hypot((lonOf(x + 0.5, bz) - lon) * kx, (latOf(y + 0.5, bz) - lat) * 110.57);
        if (d < reach * 1.2) want.push([x, y, d]);
      }
      want.sort((a, b) => a[2] - b[2]);
      const t0 = performance.now();
      for (const [x, y] of want.slice(0, 49)) {
        const k = bz + ":" + x + ":" + y; let B = btiles.get(k);
        if (!B) { B = { state: "new" }; btiles.set(k, B); }
        B.used = t;
        if (B.state === "new" && bInflight < 4) {
          B.state = "loading"; bInflight++;
          const xx = ((x % n2) + n2) % n2;
          fetch(template.replace("{z}", bz).replace("{x}", xx).replace("{y}", y)).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject()))
            .then((ab) => { B.feats = decode(new Uint8Array(ab), ["building"]).building || []; B.LL = (u, v) => [lonOf(x + u, bz), latOf(y + v, bz)]; B.state = "ready"; })
            .catch(() => { B.state = "new"; }).finally(() => { bInflight--; });
        }
        if (B.state === "ready" && B.lod !== lod && performance.now() - t0 < 6) {     // raise (or re-raise for this height) a few each frame
          if (B.mesh) { group.remove(B.mesh); B.mesh.geometry.dispose(); B.mesh = null; }
          B.mesh = buildings(B.feats, B.LL, minH, bz === 13 ? Math.round(BLD_MAX[tier] / 2) : BLD_MAX[tier]); B.lod = lod;
          if (B.mesh) group.add(B.mesh);
        }
      }
    }
    for (const [k, B] of btiles) {
      if (B.mesh) B.mesh.visible = bldOn && B.used === t && bldRise.value > 0.01;
      if (B.used < t - 30 || btiles.size > 120 && B.used !== t) { if (B.mesh) { group.remove(B.mesh); B.mesh.geometry.dispose(); } btiles.delete(k); }
    }
    // forget the tiles longest out of view, never one on screen now (dropping one in view made it load again and blink)
    if (tiles.size > 150) for (const [k, T] of [...tiles].filter(([, T]) => T.used !== t).sort((a, b) => a[1].used - b[1].used).slice(0, tiles.size - 110)) { drop(T); tiles.delete(k); }

    const live = [];
    for (const T of tiles.values()) {
      if (!T.objs) continue;
      const op = matsFor(T.z).op, vis = T.used === t && op > 0.01;
      for (const o of T.objs) o.visible = vis;
      if (vis) live.push(T);
    }
    // cars move along their roads. Only while they can be seen, and only for about 5 ms a frame: with traffic showing
    // from far up there are a lot of them, and moving them all every frame stuttered the zoom. Tiles take turns;
    // each moves by the time since its own last turn, so speeds stay right.
    const carsSeen = live.length && [...mats.values()].some((M) => M.car.opacity > 0.01);
    const a0 = performance.now();
    if (carsSeen) for (let j = 0; j < live.length && performance.now() - a0 < 5; j++) {
      const T = live[(carTurn + j) % live.length];
      if (j === live.length - 1 || performance.now() - a0 >= 4) carTurn = (carTurn + j + 1) % Math.max(1, live.length);
      const dtT = Math.min(0.5, t - (T.movedAt ?? t - dt)); T.movedAt = t;
      // (people on the pavements step up and down the street in the shader: DAY.t)
      const ca = T.objs[2].geometry.attributes.position.array, cc = T.objs[2].geometry.attributes.color.array, drive = DRIVE(localHour(T.lonC || 0));
      T.drivers.forEach((q, i) => {
        if (q.r > drive) { ca[i * 3] = ca[i * 3 + 1] = 0; ca[i * 3 + 2] = 0.5; return; }    // not on the road at this hour (hidden inside the globe)
        if (!still) { q.s += q.v * dtT; if (q.s > q.rd.len) { q.s -= q.rd.len; q.i = 1; } else if (q.s < 0) { q.s += q.rd.len; q.i = q.rd.cum.length - 1; } }
        const p = at(q.rd, q.s, q.i); q.i = p[4];
        const g = Math.min(1, Math.sin((q.s / q.rd.len) * Math.PI) * 4);   // fade where the road ends
        put(ca, i, p[0], p[1]);
        if (q.tail) { cc[i * 3] = g; cc[i * 3 + 1] = 0.25 * g; cc[i * 3 + 2] = 0.2 * g; } else { cc[i * 3] = g; cc[i * 3 + 1] = 0.97 * g; cc[i * 3 + 2] = 0.88 * g; }
      });
      T.objs[2].geometry.attributes.position.needsUpdate = T.objs[2].geometry.attributes.color.needsUpdate = true;
    }

    // street names along the streets, the bigger roads first, never on top of each other
    const close = live.filter((T) => T.z >= 14);
    if (box) {
      const nop = Math.max(0, Math.min(1, (NAMES - alt) / 0.0002)) * (mats.get(14) ? mats.get(14).op : 0);
      if (!credit) { credit = document.createElement("i"); credit.className = "credit"; credit.textContent = "Roads: © OpenStreetMap contributors, OpenFreeMap. Vehicles per person: WHO via Our World in Data. Ground: USGS The National Map (US); Sentinel-2 cloudless - s2maps.eu by EOX IT Services GmbH (Contains modified Copernicus Sentinel data 2024)"; box.appendChild(credit); }
      box.hidden = false;
      for (const el of pool) el.hidden = true;
      box.style.opacity = 1;
      if (nop > 0.01) {
        const W = box.clientWidth, H = box.clientHeight, taken = [];
        let n = 0;
        const all = close.flatMap((T) => T.names).sort((a, b) => b.major - a.major || b.len - a.len), done = new Set();
        const project = (lo, la, out) => { const a = new Float32Array(3); put(a, 0, lo, la); out.set(a[0], a[1], a[2]).multiplyScalar(surfaceR(lo, la, R) / R); world.localToWorld(out); out.project(camera); return [(out.x + 1) / 2 * W, (1 - out.y) / 2 * H]; };
        for (const s of all) {
          if (n >= 70) break; if (done.has(s.name)) continue;
          const m = Math.floor(s.pts.length / 4) * 2, j = Math.min(s.pts.length - 2, m + 2);
          const [ax, ay] = project(s.pts[m], s.pts[m + 1], v), [bx, by] = project(s.pts[j], s.pts[j + 1], v2);
          const x = (ax + bx) / 2, y = (ay + by) / 2;
          if (x < 0 || x > W || y < 0 || y > H) continue;
          let ang = Math.atan2(by - ay, bx - ax) * 180 / Math.PI; if (ang > 90) ang -= 180; if (ang < -90) ang += 180;
          const w = s.name.length * (s.major ? 7 : 6), h = 14, rad = Math.abs(ang * D), bw = Math.abs(w * Math.cos(rad)) + h * Math.abs(Math.sin(rad)), bh = Math.abs(w * Math.sin(rad)) + h * Math.abs(Math.cos(rad));
          if (taken.some((r) => Math.abs(r[0] - x) < (r[2] + bw) / 2 && Math.abs(r[1] - y) < (r[3] + bh) / 2)) continue;
          taken.push([x, y, bw, bh]); done.add(s.name);
          let el = pool[n]; if (!el) { el = document.createElement("span"); box.appendChild(el); pool.push(el); }
          if (el.textContent !== s.name) el.textContent = s.name;
          el.className = s.major ? "major" : ""; el.style.opacity = nop;
          el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%) rotate(${ang.toFixed(1)}deg)`; el.hidden = false;
          n++;
        }
      }
    }
    let take = 0; for (const [zz, M] of mats) if (zz >= PEOPLE_Z) take += M.op;
    return Math.min(1, take) * fadeIn * near;
  }
  // the simulation's people changed (the towns arrived, a new month): place everyone again
  function reset() { for (const T of tiles.values()) drop(T); tiles.clear(); shown = null; }
  return { update, reset, carScale: () => { const T = [...tiles.values()].find((T) => T.used === t && T.cpd); return T ? T.cpd : null; }, scale: () => { let m = null; for (const T of tiles.values()) if (T.used === t && T.ppd && (m == null || T.ppd < m)) m = T.ppd; return m; } };
}
