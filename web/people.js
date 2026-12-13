// Where the simulated people live, and how they feel: lights over every town of 5,000 people or more (GeoNames),
// each country's people shared out among its towns by size, so the glow from space is the same people you see
// close up; coloured like the happiness meter (red where people are unhappy, blue where they're
// happy). Countries at war dim and flicker. It shows where the world's people are, not each simulated person.
import * as THREE from "/vendor/three.min.js";
import { inRing, ringBox, inBox } from "/ringtest.js";
import { inFallout } from "/nuclear.js";
import { addLift } from "/terrain.js";

const D = Math.PI / 180;
const BUDGET = { low: 20000, medium: 60000, high: 160000, epic: 320000 };   // lights on screen: a strong card draws far more
// the pyramid: whatever part of the world is on screen gets this many more dots of its own, shared over its people by
// the population grid, so zooming in fills the view with ever more dots (each standing for fewer people)
const VIEW_DOTS = { low: 0, medium: 25000, high: 60000, epic: 120000 };
// countries the horde simulates in more detail (more simulated people) get more lights
const DETAIL = { Low: 0.6, Medium: 0.75, High: 0.9, Ultra: 1 };

// the same colours as the happiness meter under the globe. The scale reads the 0-10 life rating as it is: red
// red up to 5, orange at 6, yellow at 7, light green at 8, green at 9, blue at 10, blended in between so decimals show
// (a little more saturated than the meter, since small lights on a dark globe read paler)
const STOPS = [[5.0, [1.0, 0.24, 0.18]], [6.0, [1.0, 0.5, 0.12]], [7.0, [1.0, 0.8, 0.15]], [8.0, [0.62, 0.9, 0.22]], [9.0, [0.15, 0.85, 0.5]], [10.0, [0.1, 0.62, 1.0]]];
// raw scores: colour by the simulation's own numbers (the "Raw scores" switch under the globe), not the survey scale
let RAW = false;
export function setRaw(on) { RAW = !!on; }
const nationH = (g) => (RAW && g.happy_raw != null ? g.happy_raw : g.happiness);
function moodColor(h) {
  if (h == null) return [0.85, 0.85, 0.8];
  // blended: red up to 5, orange at 6, yellow at 7, light green at 8, green at 9, blue at 10, mixing in between
  if (h <= STOPS[0][0]) return STOPS[0][1];
  for (let i = 1; i < STOPS.length; i++) if (h <= STOPS[i][0]) {
    const [a, ca] = STOPS[i - 1], [b, cb] = STOPS[i], f = (h - a) / (b - a);
    return ca.map((v, k) => v + f * (cb[k] - v));
  }
  return STOPS[STOPS.length - 1][1];
}

// is a point on this country's land? (rings are flat lon, lat, lon, lat... arrays, as the globe loads them)
function landTest(rings) {
  if (!rings || !rings.length) return null;
  const boxes = rings.map(ringBox);
  return (x, y) => {
    for (let k = 0; k < rings.length; k++) if (inBox(boxes[k], x, y) && inRing(x, y, rings[k])) return true;
    return false;
  };
}

function put(arr, i, lon, lat, r) {
  const phi = (lon + 180) * D, la = lat * D, c = Math.cos(la);
  arr[i * 3] = -Math.cos(phi) * c * r; arr[i * 3 + 1] = Math.sin(la) * r; arr[i * 3 + 2] = Math.sin(phi) * c * r;
}
const gauss = () => { let u = 0; while (!u) u = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random()); };

// a soft round glow, so the dots blend into lit areas instead of looking like squares
function glowTexture() {
  const c = document.createElement("canvas"); c.width = c.height = 32;
  const g = c.getContext("2d"), r = g.createRadialGradient(16, 16, 0, 16, 16, 16);
  r.addColorStop(0, "rgba(255,255,255,1)"); r.addColorStop(0.45, "rgba(255,255,255,.9)"); r.addColorStop(0.7, "rgba(255,255,255,.25)"); r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r; g.fillRect(0, 0, 32, 32);
  return new THREE.CanvasTexture(c);
}

// every town of 5,000+ (the same list the close-up names come from), fetched once and shared
let TOWNS = null, townsP = null;
// the United States county by county, when the finer levels have run it: each county's simulated happiness, and
// its centre, so a US town takes the colour of its nearest county (/api/v1/us_counties)
let COUNTY = null, countyP = null, countyStamp = 0;
// fetched again whenever the world moves to a new month (before, they were fetched once per page, so after a fresh
// start the US kept the old world's county colours while its number was the new one)
let countyFor = null;
const monthOf = (s) => { const t = Date.parse("1 " + s); return isFinite(t) ? t : null; };
export function loadCounties(force) {
  if (force) countyP = null;
  if (!countyP) countyP = fetch("/api/v1/us_counties", { cache: "no-store" }).then((r) => r.json()).then((j) => {
    if (!j || !j.pts || !j.pts.length) { COUNTY = null; return null; }
    const grid = new Map();
    for (const [f, la, lo, h, raw] of j.pts) { const k = BK(lo, la); if (!grid.has(k)) grid.set(k, []); grid.get(k).push([lo, la, h, raw]); }
    COUNTY = { grid, level: j.level, date: j.date }; countyStamp++; return COUNTY;
  }).catch(() => null);
  return countyP;
}
// every other country, province by province: each Global Data Lab region's simulated happiness (/api/v1/regions),
// and where the regions are (geo/gdl_regions.png: a 0.1° grid, each cell holding its region's number, from the
// Natural Earth province outlines matched to the regions by name). A town takes its province's colour.
let REGION = null, regionMapP = null, regionFor = null;
function loadRegionMap() {
  if (!regionMapP) regionMapP = (async () => {
    const m = await fetch("/geo/gdl_regions.json").then((r) => (r.ok ? r.json() : null));
    if (!m) return null;
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = "/geo/gdl_regions.png"; });
    const c = document.createElement("canvas"); c.width = m.w; c.height = m.h;
    const g = c.getContext("2d", { willReadFrequently: true }); g.drawImage(img, 0, 0);
    const px = g.getImageData(0, 0, m.w, m.h).data, idx = new Uint16Array(m.w * m.h);
    for (let i = 0; i < idx.length; i++) idx[i] = (px[i * 4] << 8) | px[i * 4 + 1];
    const byName = new Map();                                  // "BRA|Rondonia" -> region number
    m.codes.forEach(([code, , name], i) => byName.set(code.slice(0, 3) + "|" + name, i + 1));
    return { idx, w: m.w, h: m.h, S: 1 / m.cell_deg, codes: m.codes, byName };
  })().catch(() => null);
  return regionMapP;
}
async function loadRegions() {
  const [map, j] = await Promise.all([loadRegionMap(), fetch("/api/v1/regions", { cache: "no-store" }).then((r) => r.json()).catch(() => null)]);
  if (!map || !j || !j.countries) return null;
  const H = new Float32Array(map.codes.length + 1).fill(NaN);
  let n = 0;
  for (const [iso, list] of Object.entries(j.countries))
    for (const r of list) if (r.happiness != null) for (const name of r.regions || []) {
      const i = map.byName.get(iso + "|" + name); if (i) { H[i] = r.happiness; n++; }
    }
  if (!n) return null;
  REGION = { ...map, H, date: j.date }; countyStamp++;
  return REGION;
}
function regionHappy(lon, lat, num) {
  if (!REGION || REGION.stale) return null;
  const x = Math.floor((((lon + 180) % 360) + 360) % 360 * REGION.S), y = Math.floor((90 - lat) * REGION.S);
  if (y < 0 || y >= REGION.h) return null;
  const i = REGION.idx[y * REGION.w + x];
  if (!i || REGION.codes[i - 1][1] !== num) return null;        // only within the town's own country
  const h = REGION.H[i];
  return Number.isNaN(h) ? null : h;
}
// finest of all: each town's own simulated happiness, where the finest level ran it town by town (/api/v1/towns).
// A dot takes its nearest town's (within about 30 km); further out in the countryside it takes its province's.
let TOWNH = null, townFor = null;
async function loadTownHappy() {
  const j = await fetch("/api/v1/towns", { cache: "no-store" }).then((r) => r.json()).catch(() => null);
  if (!j || !j.pts || !j.pts.length) return null;
  const grid = new Map();
  for (const [la, lo, h] of j.pts) { const k = BK(lo, la); if (!grid.has(k)) grid.set(k, []); grid.get(k).push([lo, la, h]); }
  TOWNH = { grid, date: j.date }; countyStamp++;
  return TOWNH;
}
function townHappy(lon, lat) {
  if (!TOWNH || TOWNH.stale) return null;
  let best = null, bd = 0.3 * 0.3;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
    for (const [lo, la, h] of TOWNH.grid.get(BK(lon + dx, lat + dy)) || []) {
      const d = (lo - lon) * (lo - lon) * Math.cos(lat * D) ** 2 + (la - lat) * (la - lat);
      if (d < bd) { bd = d; best = h; }
    }
  return best;
}
// a 1-degree bucket as a number (string keys like "-118:34" were built millions of times per redraw)
const BK = (lo, la) => (Math.floor(lo) + 540) * 1024 + (Math.floor(la) + 270);
const placeHappy = (p, lon, lat) => (p.num === "840" ? countyHappy(lon, lat) : townHappy(lon, lat) ?? regionHappy(lon, lat, p.num));
function countyHappy(lon, lat) {
  if (!COUNTY || COUNTY.stale) return null;
  let best = null, bd = 1e9;
  for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++)
    for (const [lo, la, h, raw] of COUNTY.grid.get(BK(lon + dx, lat + dy)) || []) {
      const d = (lo - lon) * (lo - lon) * Math.cos(lat * D) ** 2 + (la - lat) * (la - lat);
      if (d < bd) { bd = d; best = RAW && raw != null ? raw : h; }
    }
  return best;
}

// where people actually live: the GHS-POP population grid (European Commission JRC, CC BY 4.0), people per
// ~4.6 km cell (2.5 arc-minutes; 10 on phones), so the lights show suburbs, sprawl and scattered homes as they are.
// The close-up layer (local.js, osm.js) takes its density from the same grid, so zooming in splits the same glow.
let GRID = null, gridP = null, gridStamp = 0, gridSmall = null, NCACHE = null;
// only phones take the coarse grid: a coarse cell averages 16 fine ones, which lights up whole stretches of farmland
// the fine grid leaves dark, so a computer on Low (as while it helps) glowed several times brighter than on Epic
const PHONE = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 1100;
// and on a phone the coarse grid's glow is turned down to match (measured: about 3.5 times Epic's from space)
const SMALL_GLOW = 0.3;
// On Epic the many lights sit over the glow and cover most of it; Low and Medium draw far fewer lights, so the same
// glow showed through two to three times as strong (measured), and Low (as while this device helps) looked lit up.
// The glow is turned down on those tiers so every tier looks the same from space.
const TIER_GLOW = { low: 0.38, medium: 0.55, high: 1, epic: 1 };
// small: the coarser grid (10 arc-minutes, for phones and Low). Once a finer tier asks for the full grid, it is
// loaded and replaces the coarse one (before, whichever came first stayed for good, so a globe that started on Low
// while this device helped kept the coarse grid at every tier).
export function loadGrid(small) {
  if (gridP && (small || gridSmall === false)) return gridP;
  if (gridP && gridSmall === true && !small) { const prev = gridP; gridP = fetchGrid(false).then((g) => g || prev); return gridP; }
  gridP = fetchGrid(small);
  return gridP;
}
function fetchGrid(small) {
  gridSmall = !!small;
  return (async () => {
    try {
      const test = /[?&]popgrid=test\b/.test(location.search) ? "_test" : "";        // a stand-in grid, for checking the drawing only
      const meta = await fetch(`/geo/popgrid${test}.json`).then((r) => (r.ok ? r.json() : null));
      const m = meta && (small ? meta.small : meta);
      if (!m) return null;
      const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = test ? "/geo/popgrid_test.png" : small ? "/geo/popgrid_small.png" : "/geo/popgrid.png"; });
      const c = document.createElement("canvas"); c.width = m.w; c.height = m.h;
      const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(img, 0, 0);
      const rgba = x.getImageData(0, 0, m.w, m.h).data, v = new Uint8Array(m.w * m.h);
      for (let i = 0; i < v.length; i++) v[i] = rgba[i * 4];
      // area: how many fine (2.5 arc-minute) cells one cell of this grid covers, so brightness goes by how crowded a
      // place is, not by how big the cell is (a coarse cell holds 16 times the people and lit whole regions up)
      GRID = { w: m.w, h: m.h, cd: m.cell_deg, v, L: Math.log10(1 + m.max_people) / 255, area: Math.pow(m.cell_deg / (2.5 / 60), 2) }; gridStamp++;
      LUM = null;
      return GRID;
    } catch (e) { return null; }
  })();
}
const cellPeople = (b) => (b ? Math.pow(10, b * GRID.L) - 1 : 0);
// how bright a cell glows by how many live in it: a few scattered homes are a faint haze, a farm town a clear
// glow, a city full strength (by headcount, so empty desert with one ranch stays dark-ish rather than lit up)
let LUM = null;
function lum() {
  LUM = new Float32Array(256);
  // cities shine and the countryside stays dark: in crowded farmland (most of China, India, Africa's Sahel) every cell
  // has people, and a floor of light for each one washed whole countries in a solid glow
  for (let b = 1; b < 256; b++) { const n = cellPeople(b) / (GRID.area || 1), t = Math.max(0, Math.min(1, (Math.log10(n + 1) - 2.3) / 2.7)); LUM[b] = n < 200 ? 0 : Math.pow(t, 2.2); }
}
// people per km² at a point, from the grid (null until it's loaded)
export function gridDensity(lon, lat) {
  if (!GRID) return null;
  const r = Math.floor((90 - lat) / GRID.cd), c = Math.floor((((lon + 180) % 360) + 360) % 360 / GRID.cd);
  if (r < 0 || r >= GRID.h) return 0;
  const km2 = GRID.cd * 111.32 * Math.max(0.05, Math.cos(lat * D)) * GRID.cd * 110.57;
  return cellPeople(GRID.v[r * GRID.w + c]) / km2;
}

export function loadTowns() {
  if (!townsP) townsP = fetch("/geo/towns.json").then((r) => r.json()).then((j) => (TOWNS = j.towns)).catch(() => null);
  return townsP;
}

// Where every country's people live, as places with a share of its people each: every town of 5,000+ when
// the towns are in (each takes its country's people in proportion to its size, and the countryside around
// it), otherwise the country's main cities. The far-off lights (here) and the close-up people (local.js,
// osm.js) both use this list, so zooming in splits the same glow into the same people.
const placesMemo = new WeakMap();
export function townPlaces(d) {
  const key = d.globe || d;
  const hit = placesMemo.get(key);
  if (hit && hit.towns === !!TOWNS && hit.cities === d.cities && hit.county === countyStamp) return hit.v;
  const { globe, cities, shapes } = d;
  const G = (globe && globe.nations) || {}, C = (cities && cities.cities) || {};
  const places = [];
  let total = 0;
  // with the towns in: each town takes its country's people in proportion to its size (and the countryside
  // around it). A town belongs to the country of the nearest listed city whose land it's on.
  const townBased = new Set();
  if (TOWNS) {
    // which country a town is in: the countries whose outline box holds it, smallest first, tested against
    // the outline itself; places with no outline (small territories) go to the nearest listed city's country
    const boxes = [], near = [];
    for (const [num, list] of Object.entries(C)) {
      const rings = shapes && shapes.get(num), L = landTest(rings);
      if (L) {
        // the country's box (outlines across the 180° line kept whole, so Fiji's box is Fiji-sized, not the world)
        let a = Infinity, b = -Infinity, c = 90, e = -90;
        for (const r of rings) { const [ra, rb, rc, rd] = ringBox(r); a = Math.min(a, ra); b = Math.max(b, rb); c = Math.min(c, rc); e = Math.max(e, rd); }
        boxes.push([num, a, b, c, e, (b - a) * (e - c), L]);
      } else for (const ct of list) near.push([num, ct[2], ct[1]]);
    }
    boxes.sort((p, q) => p[5] - q[5]);
    const owner = (lo, la) => {
      for (const [num, a, b, c, e, , L] of boxes) if (inBox([a, b, c, e], lo, la) && L(lo, la)) return num;
      let best = null, bd = 0.6;                                  // within ~60 km of a small place's city
      for (const [num, x, y] of near) { const d = Math.hypot(x - lo, y - la); if (d < bd) { bd = d; best = num; } }
      return best;
    };
    const lands = {}; for (const bx of boxes) lands[bx[0]] = bx[6];
    const byNum = {};
    for (const [, la, lo, tp] of TOWNS) { const num = owner(lo, la); if (num) (byNum[num] = byNum[num] || []).push([lo, la, tp]); }
    for (const [num, ts] of Object.entries(byNum)) {
      const g = G[num] || {}; if (!g.pop) continue;
      const tsum = ts.reduce((a, t) => a + t[2], 0) || 1;
      townBased.add(num);
      for (const [lo, la, tp] of ts) {
        const people = g.pop * (tp / tsum);
        const ch = num === "840" ? countyHappy(lo, la) : null;          // a US town: its county's colour, when counties ran
        places.push({ num, lon: lo, lat: la, people, cp: tp, town: true, war: !!g.conflict, mood: moodColor(ch != null ? ch : nationH(g)), detail: DETAIL[g.detail] || 0.6, land: lands[num] || (() => true), outline: !!lands[num] });
        total += people;
      }
    }
  }
  // countries with no towns listed (or before the towns arrive): the country's people shared out by city size
  for (const [num, list] of Object.entries(C)) {
    if (townBased.has(num)) continue;
    const g = G[num] || {}, pop = g.pop || list.reduce((a, c) => a + c[3], 0) * 3;
    const csum = list.reduce((a, c) => a + c[3], 0) || 1;
    for (const [, lat, lon, cp] of list) {
      const people = pop * (cp / csum);                    // includes the towns and countryside nearest each city
      places.push({ num, lon, lat, people, cp, war: !!g.conflict, mood: moodColor(nationH(g)), detail: DETAIL[g.detail] || 0.6, land: landTest(shapes && shapes.get(num)) || (() => true), outline: !!(shapes && shapes.get(num) && shapes.get(num).length) });
      total += people;
    }
  }
  // how far each place's people spread (degrees): towns sit close together, so each one's spread is small; a
  // country shown only by its big cities spreads wide. Without a coastline to keep them on land (small
  // territories like Hong Kong), they stay close.
  for (const p of places) p.spread = p.town ? Math.min(p.outline ? 0.6 : 0.1, 0.03 + Math.sqrt(p.people / 1e6) * 0.09)
    : Math.min(p.outline ? 2.6 : 0.12, 0.1 + Math.sqrt(p.people / 1e6) * 0.17);
  const v = { places, total };
  placesMemo.set(key, { towns: !!TOWNS, cities: d.cities, county: countyStamp, v });
  return v;
}

export function addPeople(world, tier, data) {
  let pxScale = 1, zoomK = 1;                        // see setPixelScale, and setFade for zoomK
  const group = new THREE.Group();
  world.add(group);
  let pts = null, t = 0, makeLayer = null, NEAREST = null, detail = null, dKey = "", dAt = 0;
  const still = matchMedia("(prefers-reduced-motion: reduce)").matches;

  function clear() {
    for (const o of [...group.children]) { group.remove(o); o.geometry && o.geometry.dispose(); if (o.material) { o.material.map && o.material.map.dispose(); o.material.dispose(); } }
    pts = null; detail = null; adding = null; PREV = new Map(); dKey = ""; leaving = [];
  }

  // the glow: the whole population grid painted onto the globe, every ~5 km cell lit by how many live there and
  // coloured by how they rate their lives, so sprawl, suburbs and farm country all show from space at any zoom.
  // Kept apart from the dots (repainted at most every 20 s; a month's change in colour is small).
  let glow = null, glowAt = 0;
  function paintGlow(fcol, fwar, f, fw) {
    const now = performance.now();
    if (glow && glow.userData.stamp !== gridStamp) {         // a finer grid came in: start the glow afresh at its size
      world.remove(glow); glow.geometry.dispose(); glow.material.map.dispose(); glow.material.dispose(); glow = null;
    }
    if (glow && now - glowAt < 20000 && !(last && last.instant) && glow.userData.raw === RAW) return;   // (the raw switch repaints at once)   // a scenario playing back repaints every month
    glowAt = now; if (glow) glow.userData.raw = RAW;
    if (!LUM) lum();
    const { w, h, v } = GRID, TW = Math.min(w, tier === "epic" ? 8192 : 4096), TH = TW / 2;
    const data = glow ? glow.material.map.image.data : new Uint8Array(TW * TH * 4);
    for (let y = 0; y < TH; y++) {
      const r = Math.floor(((TH - 1 - y) * h) / TH), fr = ((r / f) | 0) * fw;      // texture rows run south to north
      for (let x = 0; x < TW; x++) {
        const c = Math.floor((x * w) / TW), b = v[r * w + c], o = (y * TW + x) * 4;
        if (!b) { data[o] = data[o + 1] = data[o + 2] = data[o + 3] = 0; continue; }
        const fi = fr + ((c / f) | 0), k = LUM[b] * (gridSmall ? SMALL_GLOW : 1) * (TIER_GLOW[tier] || 1), m = fwar[fi] ? 0.5 : 1;
        data[o] = 255 * Math.min(1, fcol[fi * 3] * k * m); data[o + 1] = 255 * Math.min(1, fcol[fi * 3 + 1] * k * m);
        data[o + 2] = 255 * Math.min(1, fcol[fi * 3 + 2] * k * m); data[o + 3] = 255;
      }
    }
    if (glow) { glow.material.map.needsUpdate = true; return; }
    const tex = new THREE.DataTexture(data, TW, TH, THREE.RGBAFormat);
    // mipmaps: seen from space, each screen pixel takes the average of all the cells under it. Without them it took
    // a few scattered cells, so the glow's strength depended on the texture's size: the smaller Low texture (used
    // while this device helps) glowed three to four times as bright as Epic's
    tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.generateMipmaps = true; tex.needsUpdate = true;
    // (1.0012: above the flat faces of every tier's globe, which are a little inside the true sphere. At 1.0003 the
    //  finer globes' surface poked through the glow's own flat faces and hid much of it, so the same glow showed
    //  three to four times as strong on Low, which is what helping switches to)
    glow = new THREE.Mesh(new THREE.SphereGeometry(1.0012, 256, 128),
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.95, blending: THREE.AdditiveBlending, depthWrite: false }));
    glow.userData.stamp = gridStamp; glow.userData.glow = true; glow.userData.raw = RAW;
    world.add(glow);
  }

  let last = null;
  // nuclear fallout rings closed or reopened (nuclear.js): redraw the dots without the people who had to leave
  const onNuke = () => { countyStamp++; if (last) setData(last); };
  window.addEventListener("simhorde:nuclear", onNuke);
  // redraws asked for in a burst (the page's first seconds, as the grid, towns, regions and counties arrive one after
  // another) are done once, a moment after the last of them: before Dec 12, 2026 each was a full redraw
  let pend = 0;
  function setData(d) {
    last = d;
    if (!pend) pend = setTimeout(() => { pend = 0; build(last); }, 150);
  }
  function build(d) {
    last = d;
    if (!TOWNS) loadTowns().then(() => { if (TOWNS && last === d) setData(d); });
    if (!COUNTY || (d.date && COUNTY.date !== d.date && countyFor !== d.date)) {
      countyFor = d.date;
      loadCounties(!!COUNTY).then((c) => { if (c && last === d) { setData(d); window.dispatchEvent(new Event("simhorde:counties")); } });
    }
    if (!REGION || (d.date && REGION.date !== d.date && regionFor !== d.date)) {
      regionFor = d.date;
      loadRegions().then((r) => { if (r && last === d) { setData(d); window.dispatchEvent(new Event("simhorde:counties")); } });
    }
    if (!TOWNH || (d.date && TOWNH.date !== d.date && townFor !== d.date)) {
      townFor = d.date;
      loadTownHappy().then((r) => { if (r && last === d) { setData(d); window.dispatchEvent(new Event("simhorde:counties")); } });
    }
    if (TOWNH) { const tm = monthOf(TOWNH.date), wm = monthOf(d.date); TOWNH.stale = tm != null && wm != null && tm > wm; }
    if (REGION) { const rm = monthOf(REGION.date), wm = monthOf(d.date); REGION.stale = rm != null && wm != null && rm > wm; }
    // counties from a later month than the world's are left over from an earlier world (before a fresh start):
    // the US then takes its national colour until the counties have run in this one
    if (COUNTY) { const cm = monthOf(COUNTY.date), wm = monthOf(d.date); COUNTY.stale = cm != null && wm != null && cm > wm; }
    if (!GRID || (gridSmall && !PHONE)) loadGrid(PHONE).then((g) => { if (g && g === GRID && last === d) { setData(d); window.dispatchEvent(new Event("simhorde:grid")); } });
    clear();
    const { places, total } = townPlaces(d);
    if (!places.length) return;
    const budget = BUDGET[tier] || BUDGET.medium;
    const pos = [], col = [], base = [], tpos = [], tcol = [], tbase = [];
    if (GRID && places.some((p) => p.town)) {
      // lights where the grid says people live, in proportion; each takes the colour of the country of the nearest
      // town (a US town: its county), and the big cities keep a bright core
      const bk = new Map(), key = BK;
      for (const p of places) { const k = key(p.lon, p.lat); if (!bk.has(k)) bk.set(k, []); bk.get(k).push(p); }
      const nearest = (lo, la) => {
        for (const R of [1, 3, 8]) {                           // remote places: look further for a town to take the colour from
          let best = null, bd = 1e9;
          for (let dx = -R; dx <= R; dx++) for (let dy = -R; dy <= R; dy++)
            for (const p of bk.get(BK(lo + dx, la + dy)) || []) {
              const q = (p.lon - lo) * (p.lon - lo) * Math.cos(la * D) ** 2 + (p.lat - la) * (p.lat - la);
              if (q < bd) { bd = q; best = p; }
            }
          if (best) return best;
        }
        return null;
      };
      // which town each cell takes its colour from depends only on where the towns are, so it's worked out once and
      // kept until they change: before Dec 12, 2026 every redraw (a dozen while the page loads, one each month) looked
      // it up again for about 470,000 cells, freezing the page for 3-4 seconds each time
      const sig = places.length + ":" + gridStamp + ":" + places.reduce((a, p) => a + p.lon * 7 + p.lat * 13, 0).toFixed(3);
      if (!NCACHE || NCACHE.sig !== sig) { NCACHE = { sig, cell: new Map(), floor: new Map() }; places.forEach((p, i) => (p._i = i)); }
      else places.forEach((p, i) => (p._i = i));
      const nearestAt = (m, k, lo, la) => { let i = m.get(k); if (i === undefined) { const p = nearest(lo, la); i = p ? p._i : -1; m.set(k, i); } return i < 0 ? null : places[i]; };
      NEAREST = nearest; nearest.id = Math.random();          // (a new id each redraw: the close-up dots then take the new colours)
      const { w, h, cd, v } = GRID;
      let everyone = 0;
      for (let i = 0; i < v.length; i++) if (v[i]) everyone += cellPeople(v[i]);
      const per = budget / everyone;
      // a floor: every populated patch (about 18 km; 37 km on low) shows at least one light, dimmer where few live
      const f = Math.max(1, Math.round((tier === "low" ? 1 / 3 : 1 / 6) / cd)), fw = Math.ceil(w / f), fh = Math.ceil(h / f);
      const fmax = new Uint8Array(fw * fh), lit = new Uint8Array(fw * fh);
      for (let r = 0; r < h; r++) {
        const la0 = 90 - (r + 1) * cd;
        for (let c = 0; c < w; c++) {
          const b = v[r * w + c];
          if (!b) continue;
          const fi = ((r / f) | 0) * fw + ((c / f) | 0); if (b > fmax[fi]) fmax[fi] = b;
          const want = cellPeople(b) * per, n = Math.floor(want) + (Math.random() < want % 1 ? 1 : 0);
          if (!n) continue;
          const lo0 = -180 + c * cd, p = nearestAt(NCACHE.cell, r * w + c, lo0 + cd / 2, la0 + cd / 2);
          if (!p) continue;
          const bright = 0.4 + 0.6 * (b / 255);
          lit[fi] = 1;
          for (let k = 0; k < n; k++) {
            const lo = lo0 + Math.random() * cd, la = la0 + Math.random() * cd;
            if (inFallout(lo, la)) continue;                     // nobody lives inside a closed fallout ring
            const ch = placeHappy(p, lo, la), mood = ch != null ? moodColor(ch) : p.mood;
            tpos.push([lo, la]); tcol.push(mood.map((x) => x * bright * (0.75 + 0.25 * Math.random()))); tbase.push(p.war);
          }
        }
      }
      const fcd = cd * f, fcol = new Float32Array(fmax.length * 3), fwar = new Uint8Array(fmax.length);
      for (let fi = 0; fi < fmax.length; fi++) {
        if (!fmax[fi]) continue;
        const lo = -180 + ((fi % fw) + 0.5) * fcd, la = 90 - (((fi / fw) | 0) + 0.5) * fcd;
        const p = nearestAt(NCACHE.floor, fi, lo, la);
        const ch = p ? placeHappy(p, lo, la) : null, mood = ch != null ? moodColor(ch) : p ? p.mood : [0.75, 0.7, 0.6];
        fcol.set(mood, fi * 3); fwar[fi] = p && p.war ? 1 : 0;
        if (lit[fi] || inFallout(lo, la)) continue;
        if (!LUM) lum();
        if (LUM[fmax[fi]] < 0.02) continue;                    // only the emptiest cells have no dot (there's no glow under them now)
        const bright = 0.15 + 0.6 * LUM[fmax[fi]];
        tpos.push([lo + (Math.random() - 0.5) * fcd, la + (Math.random() - 0.5) * fcd]); tcol.push(mood.map((x) => x * bright)); tbase.push(p ? p.war : false);
      }
      // (no glow: people are shown as dots only. The painted population glow under them was taken out, Nov 30, 2026)
      for (const p of places) if (p.cp > 150000 && !inFallout(p.lon, p.lat)) { pos.push([p.lon, p.lat]); col.push(p.mood.map((x) => x * Math.min(1, 0.55 + Math.log10(p.cp + 10) / 12))); base.push(p.war); }
    }
    for (const p of (GRID && places.some((q) => q.town)) ? [] : places) {
      const want = (p.people / total) * budget * p.detail;
      const n = p.town ? Math.floor(want) + (Math.random() < want % 1 ? 1 : 0) : Math.max(1, Math.round(want));
      // the place itself: a bright core (towns: only the bigger ones, so small towns read as soft glow)
      const b0 = Math.min(1, 0.55 + Math.log10(p.cp + 10) / 12);
      const core = !p.town || p.cp > 150000;
      if (core) { pos.push([p.lon, p.lat]); col.push(p.mood.map((v) => v * b0)); base.push(p.war); }
      const spread = p.spread;
      for (let k = core ? 1 : 0; k < n; k++) {
        let r, lo, la, tries = 0;
        do {                                                   // towns only on the country's own land, never at sea
          r = spread * Math.pow(Math.random(), 1.8) * 1.6; const a = Math.random() * Math.PI * 2;
          la = p.lat + r * Math.sin(a); lo = p.lon + (r * Math.cos(a)) / Math.max(0.2, Math.cos(p.lat * D));
        } while (!p.land(lo, la) && ++tries < 6);
        if (tries >= 6) continue;
        tpos.push([lo, la]);
        const b = p.town ? 0.55 + 0.45 * Math.random() * Math.exp(-r / spread) : 0.35 + 0.45 * Math.random() * Math.exp(-r / spread);
        tcol.push(p.mood.map((v) => v * b)); tbase.push(p.war);
      }
    }
    const big = tier === "epic" || tier === "high";
    const layer = (list, colors, wars, size) => {
      const P = new Float32Array(list.length * 3), Cc = new Float32Array(list.length * 3), f = [];
      list.forEach(([lo, la], i) => { put(P, i, lo, la, 1.00004); Cc.set(colors[i], i * 3); if (wars[i]) f.push(i); });
      for (const i of f) for (let k = 0; k < 3; k++) Cc[i * 3 + k] *= 0.45;        // war: lights at about half strength
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(P, 3));
      geo.setAttribute("color", new THREE.BufferAttribute(Cc, 3));
      geo.userData.base = Cc.slice(); geo.userData.flick = f;
      const mat = new THREE.PointsMaterial({ size: size * pxScale * zoomK, sizeAttenuation: false, map: glowTexture(), vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false });
      // toward the edge of the globe the ground is seen side-on, so the same lights crowd into a thin strip and pile up
      // into a bright glow along the rim (most visible at the bottom, where the rim is in view). Lights there shrink
      // and fade as the surface turns away, the way real city lights thin out toward the horizon.
      mat.onBeforeCompile = (sh) => {
        // A light can't be drawn smaller than one pixel: at a low resolution (Low while helping, about 0.75 of a pixel
        // per light) every light was rounded up to a whole, solid pixel at full brightness, so the globe lit up, most of
        // all toward the edge where lights shrink. Below 2.5 pixels a light is drawn at 2.5 and dimmed by the area it
        // was meant to cover, so the glow keeps the same brightness at any resolution.
        sh.vertexShader = "varying float vFace; varying float vDim;\n" + sh.vertexShader.replace("gl_PointSize = size;",
          "vec4 wp = modelMatrix * vec4(position, 1.0); vFace = clamp(dot(normalize(wp.xyz), normalize(cameraPosition - wp.xyz)), 0.0, 1.0);\n  float want = size * mix(0.35, 1.0, smoothstep(0.0, 0.6, vFace)), drawn = max(want, 2.5);\n  vDim = (want * want) / (drawn * drawn);\n  gl_PointSize = drawn;");
        sh.fragmentShader = "varying float vFace; varying float vDim;\n" + sh.fragmentShader.replace("#include <color_fragment>",
          "#include <color_fragment>\n  diffuseColor.a *= smoothstep(0.03, 0.4, vFace) * vDim;");
      };
      // set onto the raised ground from the start: the lift used to come from the globe's once-a-second pass, and a
      // layer rebuilt while zooming sat under the mountains until then, so wherever the land is high (Upland, the
      // foothills, the high desert) the dots blinked off and on as you zoomed in, while low Los Angeles kept them
      addLift(mat);
      const pt = new THREE.Points(geo, mat);
      pt.userData.size = size; group.add(pt); return pt;
    };
    makeLayer = layer;
    pts = [layer(tpos, tcol, tbase, big ? 3.4 : 2.9), layer(pos, col, base, big ? 4.6 : 3.9)];   // big enough to show how many people there are (Nov 30, 2026: about 1.7x)
  }

  // a fixed "random" number for each dot (cell, dot number, purpose): rebuilding the layer as you zoom or pan puts the
  // same dots back in the same places with the same shade, and zooming in only adds dots, so nothing jumps
  const hash = (r, c, k, s) => {
    let x = (Math.imul(r, 73856093) ^ Math.imul(c, 19349663) ^ Math.imul(k + 1, 83492791) ^ Math.imul(s + 7, 2654435761)) >>> 0;
    x = Math.imul(x ^ (x >>> 16), 2246822507) >>> 0; x = Math.imul(x ^ (x >>> 13), 3266489909) >>> 0;
    return ((x ^ (x >>> 16)) >>> 0) / 4294967296;
  };

  // the dots of the part of the world on screen (see VIEW_DOTS): rebuilt when the view has moved or zoomed enough.
  // Every dot belongs to one fine cell of the population grid, at a fixed spot (hash), and a cell shows its first n
  // dots, n going up smoothly with zoom: zooming in only adds dots and zooming out only takes some away, so nothing
  // ever jumps. (It used to group cells into bigger blocks on wide views, which reshuffled every dot at each step.)
  let PEOPLE_LUT = null, lastF = 1, leaving = [], adding = null, PREV = new Map();
  const FADE_MS = 300;
  // what each fine cell looks like (its nearest town, its colour, how bright), worked out once and kept: a rebuild is
  // then only a walk over the grid. Forgotten when the world's numbers change, or when it holds too many cells.
  let CELLS = new Map(), cellsFor = null;
  function view(lon, lat, alt) {
    const budget = VIEW_DOTS[tier] || 0;
    if (!budget || !GRID || !NEAREST || !makeLayer) return;
    // a rebuild never swaps the dots at once and never doubles them up: the dots that stay are drawn once, at full
    // brightness the whole time; only the dots that arrive fade in and only the ones that go fade out, so the picture
    // neither blinks nor pulses as you zoom
    const now = performance.now(), space = 0.95 * lastF * Math.max(0, Math.min(1, (0.75 - alt) / 0.25));   // fades out toward space
    if (detail) detail.material.opacity = space;
    if (adding) adding.material.opacity = space * Math.min(1, (now - adding.userData.born) / FADE_MS);
    for (let i = leaving.length - 1; i >= 0; i--) {
      const o = leaving[i], k = 1 - Math.max(0, Math.min(1, (now - o.userData.until) / FADE_MS));
      o.material.opacity = space * k;
      if (k <= 0) { group.remove(o); o.geometry.dispose(); o.material.map.dispose(); o.material.dispose(); leaving.splice(i, 1); }
    }
    if (alt > 0.75) {
      for (const o of [detail, adding]) if (o) { o.userData.until = now; leaving.push(o); }
      detail = adding = null; PREV = new Map(); dKey = "";
      return;
    }
    const R = Math.min(30, Math.max(0.12, alt * 57.3 * 0.8));                 // degrees from the middle of the view to its edge, roughly
    const key = [Math.round(lon / (R * 0.3)), Math.round(lat / (R * 0.3)), Math.round(Math.log(alt) / 0.25)].join(":");
    if (key === dKey || now - dAt < 350) return;
    dKey = key; dAt = now;
    const { w, h, cd, v } = GRID, Rl = Math.min(180, R / Math.max(0.2, Math.cos(lat * D)));
    if (!PEOPLE_LUT || PEOPLE_LUT.g !== GRID) { PEOPLE_LUT = new Float64Array(256); PEOPLE_LUT.g = GRID; for (let b = 0; b < 256; b++) PEOPLE_LUT[b] = cellPeople(b); }
    const LUT = PEOPLE_LUT;
    const stamp = countyStamp + ":" + gridStamp + ":" + (NEAREST && NEAREST.id);
    if (cellsFor !== stamp || CELLS.size > 600000) { CELLS = new Map(); cellsFor = stamp; }
    const r0 = Math.max(0, Math.floor((90 - lat - R) / cd)), r1 = Math.min(h - 1, Math.floor((90 - lat + R) / cd));
    const c0 = Math.floor((lon - Rl + 180) / cd), c1 = Math.floor((lon + Rl + 180) / cd);
    // the columns in view as plain runs inside the grid (split where the view crosses the 180° line), so the loops
    // below are straight array reads: a whole hemisphere takes a few milliseconds
    const runs = [];
    for (let c = c0; c <= c1;) { const cc = ((c % w) + w) % w, len = Math.min(c1 - c + 1, w - cc); runs.push(cc, cc + len - 1, c - cc); c += len; }
    let tot = 0;
    for (let r = r0; r <= r1; r++) { const row = r * w; for (let q = 0; q < runs.length; q += 3) for (let c = runs[q], e = runs[q + 1]; c <= e; c++) tot += LUT[v[row + c]]; }
    if (!tot) return;
    const per = budget / tot, dpos = [], dcol = [], dbase = [], apos = [], acol = [], abase = [], NEXT = new Map();
    for (let r = r0; r <= r1; r++) {
      const row = r * w, la0 = 90 - (r + 1) * cd;
      for (let q = 0; q < runs.length; q += 3) for (let cc = runs[q], e = runs[q + 1]; cc <= e; cc++) {
        const b = v[row + cc]; if (!b) continue;
        const c = cc + runs[q + 2];
        const ppl = LUT[b], want = ppl * per, n = Math.min(80, Math.floor(want) + (hash(r, cc, -1, 0) < want % 1 ? 1 : 0));
        if (!n) continue;
        const lo0 = -180 + c * cd, ci = row + cc;
        let cell = CELLS.get(ci);
        if (cell === undefined) {
          const p = NEAREST(lo0 + cd / 2, la0 + cd / 2);
          if (!p) cell = null;
          else {
            const ch = placeHappy(p, lo0 + cd / 2, la0 + cd / 2), bright = 0.5 + 0.5 * Math.min(1, Math.log10(ppl + 1) / 4.5);
            cell = { m: (ch != null ? moodColor(ch) : p.mood).map((x) => x * bright), war: p.war };
          }
          CELLS.set(ci, cell);
        }
        if (!cell) continue;
        for (let k = 0; k < n; k++) {
          const lo = lo0 + hash(r, cc, k, 1) * cd, la = la0 + hash(r, cc, k, 2) * cd;
          if (inFallout(lo, la)) continue;
          const f = 0.8 + 0.2 * hash(r, cc, k, 3);
          const id = ci * 80 + k, d = [lo, la, cell.m[0] * f, cell.m[1] * f, cell.m[2] * f, cell.war];
          NEXT.set(id, d);
          if (PREV.has(id)) { dpos.push([lo, la]); dcol.push([d[2], d[3], d[4]]); dbase.push(d[5]); }
          else { apos.push([lo, la]); acol.push([d[2], d[3], d[4]]); abase.push(d[5]); }
        }
      }
    }
    const size = tier === "medium" ? 2.4 : 2.8, drop = (o) => { group.remove(o); o.geometry.dispose(); o.material.map.dispose(); o.material.dispose(); };
    // the dots that go: their own layer, fading out from where they were
    const gpos = [], gcol = [], gbase = [];
    for (const [id, d] of PREV) if (!NEXT.has(id)) { gpos.push([d[0], d[1]]); gcol.push([d[2], d[3], d[4]]); gbase.push(d[5]); }
    if (gpos.length) { const g = makeLayer(gpos, gcol, gbase, size); g.userData.until = now; g.material.opacity = space; leaving.push(g); }
    while (leaving.length > 4) drop(leaving.shift());
    for (const o of [detail, adding]) if (o) drop(o);
    detail = makeLayer(dpos, dcol, dbase, size); detail.material.opacity = space;
    adding = apos.length ? makeLayer(apos, acol, abase, size) : null;
    if (adding) { adding.userData.born = now; adding.material.opacity = 0; }
    PREV = NEXT;
  }

  function update(dt) {
    if (!pts || still) return;
    t += dt;
    if (t < 0.25) return;                                    // blackouts flicker a few times a second
    t = 0;
    for (const pt of pts) {
      const g = pt.geometry, f = g.userData.flick; if (!f.length) continue;
      const c = g.attributes.color.array, b = g.userData.base;
      for (let n = 0; n < Math.min(200, f.length); n++) {
        const i = f[(Math.random() * f.length) | 0], m = Math.random() < 0.3 ? 0.1 : 1;
        for (let k = 0; k < 3; k++) c[i * 3 + k] = b[i * 3 + k] * m;
      }
      g.attributes.color.needsUpdate = true;
    }
  }

  if (data) setData(data);
  return {
    // the glow stays under the close-up people through the hand-over, so mid zoom never goes dark; at street level
    // (where one 5 km cell would fill the screen as a flat tint) it fades away and the dots and map take over
    // (the glow is capped at its normal strength from space: it never flashes brighter when the close-up layer is on)
    setFade: (f, alt) => {
      // the whole-world dots (every populated patch gets at least one, and they grow as you come in) step aside once
      // the view's own dots are there: on empty hillsides they showed as big bright blobs that were gone up close
      const base = detail && VIEW_DOTS[tier] ? Math.max(0, Math.min(1, ((alt == null ? 1 : alt) - 0.15) / 0.35)) : 1;
      lastF = f; group.visible = f > 0.01; for (const o of group.children) if (o !== detail && o !== adding && !leaving.includes(o)) o.material.opacity = 0.95 * f * base;
      // the dots grow as you zoom in (a dot is a set number of pixels, so without this they'd only spread apart):
      // as seen from space at their usual size, about 3.5 times bigger over a state, up to 6 times close in
      const z = Math.max(1, Math.min(4, Math.sqrt(1.2 / Math.max(0.01, alt == null ? 1.2 : alt))));
      if (Math.abs(z - zoomK) / zoomK > 0.005) { zoomK = z; for (const o of group.children) if (o.userData.size) o.material.size = o.userData.size * pxScale * zoomK; }
      if (glow) { const g = Math.min(0.6, Math.max(f, 0.6 * Math.max(0, Math.min(1, ((alt == null ? 1 : alt) - 0.006) / 0.03)))); glow.visible = g > 0.01; glow.material.opacity = 0.95 * g; }
    },
    // a dot's size is in the drawing's own pixels: when the globe draws at a lower resolution (while this device
    // helps simulate, or on a slow frame) the same dots would cover four times the screen and merge into one bright
    // blanket. Scaling with the resolution keeps each dot the same size on screen.
    setPixelScale(k) {
      if (Math.abs(k - pxScale) < 0.01) return;
      pxScale = k; for (const o of group.children) if (o.userData.size) o.material.size = o.userData.size * k * zoomK;
    },
    setData, update, view,
    dispose: () => { window.removeEventListener("simhorde:nuclear", onNuke); clear(); world.remove(group); if (glow) { world.remove(glow); glow.geometry.dispose(); glow.material.map.dispose(); glow.material.dispose(); glow = null; } },
  };
}
