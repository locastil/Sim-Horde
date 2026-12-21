// Sim Horde globe: the world the horde is building, drawn at the quality this device can handle.
// Quality works like a game engine's scalability settings: Low, Medium, High, Epic, or Auto, which
// picks from the graphics card and then watches for stutter: it lowers the resolution, then the
// tier, when frames start running late, and steps back up once there's been headroom for a while.
// Auto tops out at High on computers and Medium at 30 fps on phones and tablets, and drops to Low
// while this device is helping simulate, so the simulation gets the graphics chip.
import * as THREE from "/vendor/three.min.js";
import { addTraffic } from "/traffic.js";
import { addPeople } from "/people.js";
import { addLocal } from "/local.js";
import { addMoon } from "/moon.js";
import { addWeather } from "/weather.js";
import { addTerrain, U as TERRAIN } from "/terrain.js";
import { addLights } from "/lights.js";
import { addFuture } from "/future.js";
import { addCurrents } from "/currents.js";
import { setEnso, oceanStats } from "/ocean.js";
import { addLand } from "/land.js";
import { inRing } from "/ringtest.js";
import { addNight, addSunlight, updateSun } from "/sun.js";
import { addNuclear } from "/nuclear.js";
// for finding stutters: any step of a frame that takes over 12 ms is noted in window.simhordeSlow (the last 60)
const SLOW = (name, f) => { const t0 = performance.now(), r = f(), d = performance.now() - t0;
  if (d > 12) { const L = (window.simhordeSlow ||= []); L.push([name, Math.round(d), Math.round(t0)]); if (L.length > 60) L.shift(); }
  return r; };
import { addSat } from "/sat.js";
const MOON = !new URLSearchParams(location.search).has("nomoon");  // the moon is on for everyone (?nomoon hides it)

const TIERS = {
  low:    { label: "Low",    tex: 1024, seg: 40,  dpr: 1,    light: false, atmo: false, stars: 0,    spec: false, aa: false, layers: ["countries_low"], fps: 30 },
  medium: { label: "Medium", tex: 2048, seg: 72,  dpr: 1.25, light: true,  atmo: true,  stars: 0,    spec: false, aa: true,  layers: ["countries"], lines: ["borders_hi", "coast_hi"], fps: 60 },
  high:   { label: "High",   tex: 4096, seg: 128, dpr: 1.5,  light: true,  atmo: true,  stars: 1800, spec: true,  aa: true,  layers: ["countries", "admin1"], lines: ["borders_hi", "coast_hi", "admin1_lines"], fps: 60 },
  epic:   { label: "Epic",   tex: 8192, seg: 192, dpr: 2,    light: true,  atmo: true,  stars: 4500, spec: true,  aa: true,  layers: ["countries", "admin1", "us_counties"], lines: ["borders_hi", "coast_hi", "admin1_lines"], fps: 60 },
};
const ORDER = ["low", "medium", "high", "epic"];
const CA = { lon: -119.4, lat: 37.2, box: [-125, 32, -113.8, 42.4] };
const store = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } },
                set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ------------------------------------------------------------ switching the browser's graphics card */
function fillGpuHelp(box, current) {
  const ua = navigator.userAgent;
  const ol = box.querySelector(".gh-steps");
  const li = (html) => { const e = document.createElement("li"); e.innerHTML = html; ol.appendChild(e); };
  if (/Windows/.test(ua)) {
    const edge = /Edg\//.test(ua), firefox = /Firefox\//.test(ua);
    const browser = edge ? "Edge" : firefox ? "Firefox" : "Chrome";
    const exe = edge ? "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe"
      : firefox ? "C:\\Program Files\\Mozilla Firefox\\firefox.exe"
      : "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const restart = edge ? "edge://restart" : firefox ? null : "chrome://restart";
    li(`<a class="gh-btn" href="ms-settings:display-advancedgraphics">Open Windows graphics settings</a>, click <b>${browser}</b> and pick your card. ` +
       `<small>Not listed? <i>Add desktop app</i> &rarr; <b>Browse</b>, and paste <span class="gh-path"><code>${exe}</code><button type="button" class="gh-copy">Copy</button></span></small>`);
    li(restart ? `Restart ${browser}: type <code>${restart}</code> in the address bar and press Enter.` : `Quit ${browser} completely and open it again.`);
    const cp = box.querySelector(".gh-copy");
    if (cp) cp.addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(exe); cp.textContent = "Copied"; } catch { cp.textContent = "Select and copy it"; }
    });
  } else if (/Mac OS X/.test(ua)) {
    li("Connect your display to the external graphics card, then reopen the browser on that display. macOS gives apps the card that drives their screen.");
  } else {
    li("Most Linux browsers draw on the card driving the screen. Connect your display to the card you want, or start the browser with your driver's offload setting (for NVIDIA: <code>__NV_PRIME_RENDER_OFFLOAD=1</code>).");
  }
}

/* ------------------------------------------------------------ hardware */
function probeGPU() {
  const c = document.createElement("canvas");
  const opt = { powerPreference: "high-performance" };          // ask for the same card the globe will draw on
  const gl = c.getContext("webgl2", opt) || c.getContext("webgl", opt);
  if (!gl) return { ok: false, name: "No WebGL", maxTex: 0 };
  const ext = gl.getExtension("WEBGL_debug_renderer_info");
  let raw = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
  raw = String(raw || "");
  let name = raw.replace(/\((TM|R)\)/gi, "");
  const m = name.match(/^ANGLE \((.*)\)$/);
  if (m) {
    const parts = m[1].split(",").map((x) => x.trim());
    name = (parts[1] || parts[0]).replace(/^ANGLE Metal Renderer:\s*/i, "").replace(/\s*\(0x[0-9a-f]+\).*$/i, "").replace(/\s+(Direct3D|OpenGL|Vulkan).*$/i, "");
  }
  name = name.replace(/\s+/g, " ").trim();
  const maxTex = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  const lose = gl.getExtension("WEBGL_lose_context"); if (lose) lose.loseContext();
  return { ok: true, name: (name && !/^(webkit webgl|unknown)/i.test(name)) ? name : "this device", raw, maxTex };
}

function tierFor(gpu) {
  const s = gpu.raw + " " + gpu.name;
  let t = "medium";
  if (/swiftshader|llvmpipe|software|microsoft basic|mali-[gt]?[0-7]\d\b|adreno\D*[1-5]\d\d\b|powervr/i.test(s)) t = "low";
  else if (/rtx\s?(40|50)\d\d|rx\s?[79]\d{3}|apple m[2-9] (max|ultra)|radeon pro w7/i.test(s)) t = "epic";
  else if (/rtx\s?(20|30)\d\d|rx\s?6\d{3}|apple m\d|arc a7|rtx a\d/i.test(s)) t = "high";
  const mem = navigator.deviceMemory || 8;
  const small = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 800;
  if (mem <= 4 && ORDER.indexOf(t) > 1) t = "medium";
  if (small && t === "epic") t = "high";
  while (TIERS[t].tex > gpu.maxTex && t !== "low") t = ORDER[ORDER.indexOf(t) - 1];
  return t;
}

/* ------------------------------------------------------------ map texture */
const geoCache = {};
function loadLayer(name) {
  if (!geoCache[name]) geoCache[name] = fetch(`/geo/${name}.json`).then((r) => r.json()).then((d) => decode(d));
  return geoCache[name];
}
function decode(d) {
  const q = d.q;
  return d.f.map(([name, rings]) => [name, rings.map((flat) => {
    const out = new Float32Array(flat.length); let x = 0, y = 0;
    for (let i = 0; i < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; out[i] = x / q; out[i + 1] = y / q; }
    return out;
  })]);
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return ((h >>> 0) % 1000) / 1000; }

function tracePath(ctx, ring, W, H, shift) {
  let prev = ring[0];
  let ox = 0;
  ctx.moveTo(((prev + 180) / 360) * W + shift, ((90 - ring[1]) / 180) * H);
  for (let i = 2; i < ring.length; i += 2) {
    let lon = ring[i] + ox;
    if (lon - prev > 180) { ox -= 360; lon -= 360; } else if (prev - lon > 180) { ox += 360; lon += 360; }
    prev = lon;
    ctx.lineTo(((lon + 180) / 360) * W + shift, ((90 - ring[i + 1]) / 180) * H);
  }
  ctx.closePath();
}
function drawRing(ctx, ring, W, H) {
  let mn = 1e9, mx = -1e9, prev = ring[0], ox = 0;
  for (let i = 0; i < ring.length; i += 2) {
    let lon = ring[i] + ox;
    if (lon - prev > 180) { ox -= 360; lon -= 360; } else if (prev - lon > 180) { ox += 360; lon += 360; }
    prev = lon; mn = Math.min(mn, lon); mx = Math.max(mx, lon);
  }
  tracePath(ctx, ring, W, H, 0);
  if (mn < -180) tracePath(ctx, ring, W, H, W);
  if (mx > 180) tracePath(ctx, ring, W, H, -W);
}

// mountains and valleys you can see from space: a shaded-relief image (sun from the north-west, heights
// exaggerated), made from the AWS Open Data terrain tiles (Mapzen Terrarium: SRTM, GMTED, ETOPO1), laid over
// the land; the sea floor gets a much fainter touch. 195 in the image is flat ground.
let reliefP = null;
const img = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = no; i.src = src; });
function loadRelief() { return reliefP || (reliefP = Promise.all([img("/geo/relief_shade.webp"), img("/geo/relief_elev.webp")]).catch(() => null)); }
async function shadeRelief(ctx, W, H, tier) {
  const r = await loadRelief(); if (!r) return;
  const w = tier === "low" ? Math.min(W, 2048) : W, h = w / 2;          // phones: a smaller pass, scaled up
  const tmp = document.createElement("canvas"); tmp.width = w; tmp.height = h;
  const t = tmp.getContext("2d", { willReadFrequently: true });
  t.drawImage(r[0], 0, 0, w, h); const sh = t.getImageData(0, 0, w, h).data;
  t.drawImage(r[1], 0, 0, w, h); const el = t.getImageData(0, 0, w, h).data;
  if (w !== W) { t.drawImage(ctx.canvas, 0, 0, w, h); } else t.drawImage(ctx.canvas, 0, 0);
  const base = t.getImageData(0, 0, w, h), o = base.data;
  for (let p = 0; p < o.length; p += 4) {
    const land = el[p] >= 128, f = sh[p] / 195 - 1;                    // -1 (deep shadow) .. +0.3 (sunlit slope)
    const k = land ? 1.25 : 0.12;                                       // the sea floor barely shows: its ridges read as pale haze
    const high = land ? Math.max(0, Math.min(1, (el[p] - 178) / 60)) * 0.22 : 0;   // above ~2,500 m: a little paler
    for (let c = 0; c < 3; c++) {
      let v = o[p + c] * (1 + f * k);
      v += (190 - v) * high;
      o[p + c] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
  t.putImageData(base, 0, 0);
  ctx.drawImage(tmp, 0, 0, W, H);
}

// the planet's real colours: Sentinel-2 cloudless 2024 by EOX IT Services GmbH (the same tiles as the close-up ground,
// sat.js), stitched into one picture of the whole planet: web-mercator tiles laid into the globe's own latitude and
// longitude grid, a strip at a time. A coarse picture first (64 tiles, quick), then a sharper one on High and Epic.
// Until it arrives (or if it can't), the plain map below is painted instead.
const EOX_T = (z, x, y) => `https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2024_3857/default/g/${z}/${y}/${x}.jpg`;
const imagery = new Map();                                  // zoom -> { img } once stitched
function stitch(z) {
  const n = 2 ** z, W = 256 * n, H = W / 2;
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const g = cv.getContext("2d");
  g.fillStyle = "#0b2a4a"; g.fillRect(0, 0, W, H);                         // open ocean, and the poles beyond 85°
  g.fillStyle = "#e8eef2"; g.fillRect(0, H * (1 - 5 / 180), W, H * 5 / 180); // Antarctica's ice past the tiles' edge
  const latOf = (y) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180 / Math.PI;
  const S = 16;                                                              // strips a tile: mercator to the globe's grid
  const one = (x, y) => new Promise((ok) => {
    const im = new Image(); im.crossOrigin = "anonymous";
    im.onload = () => {
      for (let k = 0; k < S; k++) {
        const a = latOf((y + k / S) / n), b = latOf((y + (k + 1) / S) / n);
        // on whole pixels: a strip starting or ending part-way through a pixel only half covered it, and the dark
        // ocean painted underneath showed through as a thin line every strip (Dec 16, 2026: rows of faint lines
        // across the Sahara and Arabia)
        const ya = Math.round((90 - a) / 180 * H), yb = Math.round((90 - b) / 180 * H);
        if (yb > ya) g.drawImage(im, 0, (k * 256) / S, 256, 256 / S, x * 256, ya, 256, yb - ya);
      }
      ok(true);
    };
    im.onerror = () => ok(false);
    im.src = EOX_T(z, x, y);
  });
  // tiles that fail are tried again, up to 4 more rounds a few seconds apart (Dec 19, 2026: when the tile server was
  // slow, a fifth of the tiles failing meant the whole picture was dropped for good, and the globe stayed on the
  // plain dark map until a reload)
  let todo = []; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) todo.push([x, y]);
  const total = todo.length;
  const round = async () => {
    const jobs = todo, failed = []; let next = 0;
    const lane = async () => { while (next < jobs.length) { const j = jobs[next++]; if (!(await one(j[0], j[1]))) failed.push(j); } };
    await Promise.all(Array.from({ length: 12 }, lane)); todo = failed;
  };
  return (async () => {
    for (let r = 0; r < 5 && todo.length; r++) { if (r) await new Promise((w) => setTimeout(w, 3000 * r)); await round(); }
    return total - todo.length > total * 0.8 ? cv : null;
  })();
}
function fetchImagery(z, then) {
  if (!imagery.has(z)) {
    const slot = { img: null, wait: [] }; imagery.set(z, slot);
    stitch(z).then((cv) => { if (!cv) { imagery.delete(z); return; } slot.img = cv; slot.wait.forEach((f) => f()); window.dispatchEvent(new Event("simhorde:imagery")); });
  }
  const slot = imagery.get(z);
  if (then) { if (slot.img) then(); else slot.wait.push(then); }
  return slot.img;
}
function imageryFor(W) {
  const z = W >= 4096 ? 4 : 3;                                // 4096 px wide on High and Epic, 2048 otherwise
  if (z === 3) return fetchImagery(3);
  return (imagery.get(4) && imagery.get(4).img) || fetchImagery(3, () => fetchImagery(4));
}

// the sea the simulated world has risen to (IPCC AR6, SSP2-4.5: the engine's "sea", metres above 1995-2014): low coastal
// land goes under. geo/lowland.png holds, for each 0.088° cell, the share of its land at or below 1, 2 and 3 m (red,
// green, blue), from the same AWS terrain tiles (Mapzen Terrarium, zoom 5) as the relief; land already below the sea
// (polders behind dikes) is left dry.
let lowP = null, floodCache = null;
async function floodLayer(sea) {
  if (!(sea > 0.02)) return null;
  const key = Math.round(sea * 50);
  if (floodCache && floodCache.key === key) return floodCache.cv;
  const im = await (lowP || (lowP = img("/geo/lowland.png").catch(() => null)));
  if (!im) return null;
  const cv = document.createElement("canvas"); cv.width = im.width; cv.height = im.height;
  const g = cv.getContext("2d", { willReadFrequently: true }); g.drawImage(im, 0, 0);
  const d = g.getImageData(0, 0, cv.width, cv.height), o = d.data, s = Math.min(3, sea);
  for (let p = 0; p < o.length; p += 4) {
    const r = o[p], gg = o[p + 1], b = o[p + 2];
    const f = s <= 1 ? r * s : s <= 2 ? r + (gg - r) * (s - 1) : gg + (b - gg) * (s - 2);
    o[p] = 22; o[p + 1] = 46; o[p + 2] = 70; o[p + 3] = Math.min(255, f * 1.15);    // shallow new sea
  }
  g.putImageData(d, 0, 0);
  floodCache = { key, cv };
  return cv;
}

async function paintBase(tier, W, H, world) {
  const T = TIERS[tier];
  const cv = document.createElement("canvas"); cv.width = W; cv.height = H;
  const ctx = cv.getContext("2d");
  const sea = ctx.createLinearGradient(0, 0, 0, H);
  sea.addColorStop(0, "#0d1a2e"); sea.addColorStop(0.5, "#10233d"); sea.addColorStop(1, "#0d1a2e");
  ctx.fillStyle = sea; ctx.fillRect(0, 0, W, H);
  const photo = imageryFor(W);
  if (photo) ctx.drawImage(photo, 0, 0, W, H);              // the real planet; borders drawn over it, no painted land
  { const fl = await floodLayer(world && world.sea); if (fl) { ctx.imageSmoothingEnabled = true; ctx.drawImage(fl, 0, 0, W, H); } }
  const spec = null;                                     // no shine map: nothing is reflective
  let sctx = null;
  if (spec) { spec.width = W / 2; spec.height = H / 2; sctx = spec.getContext("2d"); sctx.fillStyle = "#fff"; sctx.fillRect(0, 0, W / 2, H / 2); sctx.fillStyle = "#000"; }
  const lw = W / 4096;
  for (const layer of T.layers) {
    const feats = await loadLayer(layer);
    for (const [name, rings] of feats) {
      ctx.beginPath(); for (const r of rings) drawRing(ctx, r, W, H);
      if (photo) {
        if (layer.startsWith("countries") && !T.lines) { ctx.strokeStyle = "rgba(230,236,245,.45)"; ctx.lineWidth = Math.max(0.6, 1.1 * lw); ctx.stroke(); }
      } else if (layer.startsWith("countries")) {
        const v = hash(name);
        const L = 21;                     // the same land on every tier (Low's lighter land made the whole globe brighter while helping)
        // dark land, so the city lights (coloured by happiness) carry where people live and how they feel
        ctx.fillStyle = `hsl(${212 + v * 14}, ${16 + v * 8}%, ${L + v * 6}%)`;
        ctx.fill("evenodd");
        if (sctx) { sctx.beginPath(); for (const r of rings) drawRing(sctx, r, W / 2, H / 2); sctx.fill("evenodd"); }
        if (!T.lines) { ctx.strokeStyle = "rgba(150,175,205,.55)"; ctx.lineWidth = Math.max(0.6, 1.1 * lw); ctx.stroke(); }   // finer tiers draw sharp vector borders instead
      } else if (layer === "admin1") {
        const v = hash(name);
        ctx.fillStyle = `hsla(${210 + v * 20}, 22%, ${24 + v * 7}%, .55)`; ctx.fill("evenodd");
        if (!T.lines) { ctx.strokeStyle = "rgba(140,165,195,.28)"; ctx.lineWidth = Math.max(0.4, 0.7 * lw); ctx.stroke(); }
      } else {
        ctx.strokeStyle = "rgba(140,165,195,.22)"; ctx.lineWidth = Math.max(0.3, 0.45 * lw); ctx.stroke();
      }
    }
  }
  if (!photo) await shadeRelief(ctx, W, H, tier);          // with the real picture, the mountains are lit live by the sun (sun.js)
  // no outlines for conflict or protest: the globe reads as the real planet, with the simulation's people and
  // traffic on it; a country's popup says what it's going through
  return { cv, spec, photo: !!photo };
}

// happiness, 0-10: coral (less happy) through amber and green to blue (happier)
const HAPPY_STOPS = [[5.0, [232, 76, 61]], [6.0, [240, 140, 64]], [7.0, [242, 200, 92]], [8.0, [160, 210, 70]], [9.0, [50, 190, 120]], [10.0, [40, 150, 230]]];
function happyColor(h) {
  // blended: red up to 5, orange at 6, yellow at 7, light green at 8, green at 9, blue at 10, mixing in between
  const s = HAPPY_STOPS;
  if (h <= s[0][0]) return `rgb(${s[0][1].join(",")})`;
  for (let i = 1; i < s.length; i++) if (h <= s[i][0]) {
    const t = (h - s[i - 1][0]) / (s[i][0] - s[i - 1][0]), a = s[i - 1][1], b = s[i][1];
    return `rgb(${a.map((v, k) => Math.round(v + (b[k] - v) * t)).join(",")})`;
  }
  return `rgb(${s[s.length - 1][1].join(",")})`;
}

/* ------------------------------------------------------------ the globe */
export function mountGlobe(root, opts = {}) {
  const canvasWrap = root.querySelector(".gl");
  const hud = root.querySelector(".hud");
  const tip = root.querySelector(".gtip");
  const gpu = probeGPU();
  if (!gpu.ok) { root.classList.add("nogl"); hud.querySelector(".hw").textContent = "This browser can't draw 3D graphics."; return; }
  const handheld = matchMedia("(pointer: coarse)").matches && Math.min(screen.width, screen.height) < 1100;
  // Auto never goes above this; Epic is a choice. opts.ceiling lowers it: the embedded globe (embed.html) is a small
  // frame on other sites, where High's 4096 px planet (320 satellite tiles, every state and province) only slows the first load
  const CEIL = opts.ceiling && TIERS[opts.ceiling] && ORDER.indexOf(opts.ceiling) < ORDER.indexOf(handheld ? "medium" : "high") ? opts.ceiling : handheld ? "medium" : "high";
  const capTier = (t) => ORDER[Math.min(ORDER.indexOf(t), ORDER.indexOf(CEIL))];
  const autoTier = capTier(tierFor(gpu));
  let helping = false, ceiling = autoTier, beforeHelp = null;                       // ceiling: the highest tier Auto may climb back to
  const urlQ = new URLSearchParams(location.search).get("quality");
  let mode = (urlQ && (TIERS[urlQ] || urlQ === "auto")) ? urlQ : "auto";     // everyone starts on Auto each visit
  let tier = mode === "auto" ? autoTier : mode;

  let worldData = null, painting = false, repaintQueued = false, building = false;
  let weather = null, weatherOn = true;
  const cheapSky = () => tier === "low" || handheld;        // phones and Low: one picture, shorter wind paths
  let traffic = null, people = null, local = null, moon = null, atmoMat = null, peopleKey = "";
  let terrain = null, liftScan = 0, lights = null, future = null, land = null, currents = null;
  // the city lights only need redrawing when which countries are at war changes
  const warKey = () => Object.entries((tdata.globe && tdata.globe.nations) || {}).filter(([, n]) => n.conflict).map(([k]) => k).join();
  const refreshPeople = (force) => {
    if (!people || !tdata.globe || !tdata.cities) return;
    const k = warKey(); if (!force && k === peopleKey) return;
    peopleKey = k; people.setData(tdata); if (local) local.setData(tdata);
  };
  const tdata = { globe: null, markets: null, cities: null };     // flights and ships: an illustration driven by the simulation
  const refreshTraffic = async () => {
    try {
      const [m, c, b] = await Promise.all([fetch("/api/v1/markets").then((r) => r.json()).catch(() => null), tdata.cities || fetch("/geo/cities.json").then((r) => r.json()),
                                           tdata.base || fetch("/scenario/base.json").then((r) => r.json()).catch(() => null)]);
      if (m) tdata.markets = m; tdata.cities = c; if (b) tdata.base = b;
      if (traffic && tdata.globe) traffic.setData(tdata);
      refreshPeople(false);
    } catch (e) {}
  };
  refreshTraffic(); setInterval(refreshTraffic, 120000);
  let renderer, scene, camera, world, tilt, earth, tex, specTex, base, raf = 0, built = 0, sunAt = 0, nuclear = null, sat = null;
  const alt = () => zoom - 1;
  let lon = Math.random() * 360 - 180, lat = 15, vLon = reduceMotion ? 0 : 0.035, vLat = 0, dragging = false, zoom = 4.0;
  // tilt close up: pitch leans the camera toward the horizon, heading turns it (0 = looking north)
  let pitch = 0, heading = 0, tilting = false;
  const pitchMax = () => 1.25 * Math.max(0, Math.min(1, (0.45 - alt()) / 0.4));
  let visible = true, frames = 0, tAcc = 0, slow = 0, lowWindows = 0, goodWindows = 0, lastT = performance.now(), fps = 0, dprScale = 1;
  let probation = 0, holdUntil = 0;                              // after stepping up: watch closely, and back off if it was too much
  const fpsOf = (t) => (mode === "auto" && handheld) ? 30 : TIERS[t].fps;

  function setHud() {
    hud.querySelector(".hw").textContent = gpu.name;
    hud.querySelector(".q").textContent = TIERS[tier].label + (mode === "auto" ? (helping ? " (auto, helping)" : " (auto)") : "");
    hud.querySelectorAll("button[data-q]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.q === mode)));
  }

  // Borders and coastlines as sharp lines on the globe (Natural Earth 1:10m), not painted into the picture, so they
  // stay crisp however close you zoom: country borders, coastlines and, on High and Epic, states and provinces.
  let lineGroup = null;
  const LINE_LOOK = { borders_hi: [0x9fb6d2, 0.75], coast_hi: [0x8aa6c8, 0.6], admin1_lines: [0x8ca5c3, 0.32] };
  async function addLines(T, myBuild) {
    lineGroup = null;
    if (!T.lines) return;
    const group = new THREE.Group(), D = Math.PI / 180, R = 1.0004;
    for (const name of T.lines) {
      let feats; try { feats = await loadLayer(name); } catch (e) { continue; }
      if (myBuild !== built) return;
      let n = 0; for (const [, segs] of feats) for (const f of segs) n += Math.max(0, f.length / 2 - 1);
      const pos = new Float32Array(n * 6); let k = 0;
      const put = (lo, la) => { const phi = (lo + 180) * D, a = la * D, c = Math.cos(a);
        pos[k++] = -Math.cos(phi) * c * R; pos[k++] = Math.sin(a) * R; pos[k++] = Math.sin(phi) * c * R; };
      for (const [, segs] of feats) for (const f of segs) for (let i = 2; i < f.length; i += 2) { put(f[i - 2], f[i - 1]); put(f[i], f[i + 1]); }
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      const [color, op] = LINE_LOOK[name] || [0x9fb6d2, 0.5];
      const l = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color, transparent: true, opacity: op, depthWrite: false }));
      l.userData.op = op; l.renderOrder = 1; group.add(l);
    }
    if (myBuild !== built) return;
    world.add(group); lineGroup = group;
  }

  // the haze is never drawn where the planet stands in front of it: the line of sight is tested against the globe
  // itself, not only the depth buffer. (While this device helped, the haze from the far side of the globe came
  // through the planet on some cards as a pale blue veil over the whole Earth.)
  const BEHIND = "{ vec3 rd = normalize(p); float b = dot(rd, C), h = b * b - dot(C, C) + 1.0; if (h > 0.0 && b - sqrt(h) > 0.0 && b - sqrt(h) < length(p) - 0.0005) discard; }\n";
  async function build() {
    const myBuild = ++built; building = true;
    const T = TIERS[tier];
    root.classList.add("loading");
    if (renderer && weather && weather.save) weather.save();      // the running weather carries over to the new globe (weather.js)
    if (renderer) { cancelAnimationFrame(raf); renderer.dispose(); renderer.domElement.remove(); scene.traverse((o) => { o.geometry && o.geometry.dispose(); o.material && o.material.dispose(); }); tex && tex.dispose(); specTex && specTex.dispose(); }
    const W = Math.min(T.tex, gpu.maxTex), H = W / 2;
    const painted = await paintBase(tier, W, H, worldData);
    if (myBuild !== built) return;
    base = painted.cv;
    const live = document.createElement("canvas"); live.width = W; live.height = H; live.getContext("2d").drawImage(base, 0, 0);

    renderer = new THREE.WebGLRenderer({ antialias: T.aa, alpha: true, powerPreference: "high-performance", logarithmicDepthBuffer: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio || 1, T.dpr) * dprScale);
    canvasWrap.appendChild(renderer.domElement);
    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(32, 1, 0.01, 200);
    tilt = new THREE.Group(); world = new THREE.Group(); tilt.add(world); scene.add(tilt);

    tex = new THREE.CanvasTexture(live); tex.colorSpace = THREE.SRGBColorSpace;
    building = false;
    if (!painted.photo) {                              // painted before the planet's picture came in: paint again once it has
      const go = () => { if (myBuild !== built || !worldData) return; if (painting) repaintQueued = true; else repaintBase(); };
      if (imageryFor(W)) setTimeout(go, 0); else fetchImagery(W >= 4096 ? 4 : 3, go);
    }
    tex.anisotropy = T.spec ? renderer.capabilities.getMaxAnisotropy() : 1;
    // every tier lit the same way: a plain matte surface (no shine or reflection anywhere) under one even light,
    // so no tier, and no direction you turn the globe, is brighter than another
    const mat = addSunlight(addNight(new THREE.MeshLambertMaterial({ map: tex })), true);   // day, night and the sun on the mountains (sun.js)
    land = addLand(mat); if (tdata.globe) land.setWorld(tdata.globe);     // the simulated satellite picture: seasons, snow, droughts, cities, forests (land.js)
    scene.add(new THREE.AmbientLight(0xffffff, 2.65));
    earth = new THREE.Mesh(new THREE.SphereGeometry(1, T.seg, T.seg / 2), mat);
    world.add(earth);
    if (terrain) terrain.dispose();
    if (sat) sat.dispose();
    terrain = addTerrain(world, earth, tier, renderer);            // mountains that rise as you zoom in (terrain.js)
    sat = addSat(world, tier);                                     // the real ground close up: aerial and satellite pictures (sat.js)
    addLines(T, myBuild); spotGroup = null; drawSpots();
    if (lights) lights.dispose();
    if (future) future.dispose();
    future = addFuture(world); if (tdata.globe) future.set(tdata.globe.projects);   // the simulated world's building projects (future.js)
    if (currents) currents.dispose();
    currents = addCurrents(world, tier, renderer); if (tdata.globe) { currents.setWorld(tdata.globe); setEnso(tdata.globe.enso); }
    currents.setBase(tex);   // ocean currents: real to start, then simulated (currents.js)
    if (nuclear) nuclear.dispose();
    nuclear = addNuclear(world);                               // where nuclear weapons fell: destroyed cities, closed fallout rings (nuclear.js)
    lights = addLights(world, tier);                          // light pollution: the real night lights, faint (lights.js)
    if (tdata.globe && lights.setGlow) lights.setGlow(tdata.globe.nations);     // each country's development since the start
    people = addPeople(world, tier, null); dotScale(); document.querySelectorAll(".city-names, .street-names").forEach((b) => (b.textContent = "")); local = addLocal(world, tier); refreshPeople(true);
    traffic = addTraffic(world, tier, tdata.globe && tdata.cities ? tdata : null);
    moon = MOON ? addMoon(scene, world, camera) : null; if (moon && tdata.globe) moon.setWorld(tdata.globe);
    if (weather) weather.dispose();                    // the old globe's sky (its timers stop with it)
    weather = weatherOn ? addWeather(world, cheapSky(), renderer, tier, () => tdata.globe && tdata.globe.date) : null;
    drawPiece();
    if (false) {                                       // no haze or rim glow on any tier (the same lighting everywhere)
      // (both glows take part in the log depth buffer, so the far side of the haze is hidden behind the planet and
      //  can't wash over it; without that, the haze from the back of the globe showed through as a bright veil)
      const atmo = new THREE.Mesh(new THREE.SphereGeometry(1.07, T.seg / 2, T.seg / 4), atmoMat = new THREE.ShaderMaterial({
        side: THREE.BackSide, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        uniforms: { k: { value: tier === "epic" ? 0.3 : 0.24 } },
        vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec3 n; varying vec3 p; varying vec3 C; void main(){ n = normalize(normalMatrix*normal); vec4 mv = modelViewMatrix*vec4(position,1.0); p = mv.xyz; C = (viewMatrix*vec4(0.0,0.0,0.0,1.0)).xyz; gl_Position = projectionMatrix*mv;\n#include <logdepthbuf_vertex>\n}",
        fragmentShader: "#include <logdepthbuf_pars_fragment>\nuniform float k; varying vec3 n; varying vec3 p; varying vec3 C; void main(){\n#include <logdepthbuf_fragment>\n" + BEHIND + "float f = pow(clamp(0.62 - dot(n, vec3(0.0, 0.0, 1.0)), 0.0, 1.0), 2.4); gl_FragColor = vec4(0.32, 0.56, 1.0, 1.0) * f * k; }",
      }));
      scene.add(atmo);
      const rim = new THREE.Mesh(new THREE.SphereGeometry(1.003, T.seg, T.seg / 2), new THREE.ShaderMaterial({
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
        vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec3 n; varying vec3 p; varying vec3 C; void main(){ n = normalize(normalMatrix*normal); vec4 mv = modelViewMatrix*vec4(position,1.0); p = mv.xyz; C = (viewMatrix*vec4(0.0,0.0,0.0,1.0)).xyz; gl_Position = projectionMatrix*mv;\n#include <logdepthbuf_vertex>\n}",
        fragmentShader: "#include <logdepthbuf_pars_fragment>\nvarying vec3 n; varying vec3 p; varying vec3 C; void main(){\n#include <logdepthbuf_fragment>\n" + BEHIND + "float f = pow(1.0 - abs(dot(n, normalize(-p))), 2.6); gl_FragColor = vec4(0.45, 0.68, 1.0, 1.0) * f * 0.2; }",
      }));
      scene.add(rim);
    }
    if (T.stars) {
      const g = new THREE.BufferGeometry(), n = T.stars, pos = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { const u = Math.random() * 2 - 1, a = Math.random() * 6.283, r = 40 + Math.random() * 20, s = Math.sqrt(1 - u * u);
        pos[i * 3] = r * s * Math.cos(a); pos[i * 3 + 1] = r * u; pos[i * 3 + 2] = r * s * Math.sin(a); }
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      scene.add(new THREE.Points(g, new THREE.PointsMaterial({ color: 0xbfd4ff, size: tier === "epic" ? 0.11 : 0.09, transparent: true, opacity: 0.8, depthWrite: false })));
    }
    resize();
    setHud();
    root.classList.remove("loading");
    frames = 0; tAcc = 0; slow = 0; lowWindows = 0; lastT = performance.now();
    raf = requestAnimationFrame(loop);
  }

  function resize() {
    if (!renderer) return;
    const r = canvasWrap.getBoundingClientRect();
    renderer.setSize(r.width, r.height, false);
    camera.aspect = r.width / Math.max(1, r.height); camera.updateProjectionMatrix();
  }

  let lastFrame = 0;
  function loop(now) {
    raf = requestAnimationFrame(loop);
    if (!visible) return;
    const minGap = 1000 / fpsOf(tier) - 2;
    if (now - lastFrame < minGap) return;
    const frameGap = (now - (lastFrame || now)) / 1000, dt = Math.min(0.05, frameGap); lastFrame = now;
    if (moon) moon.tick(now);
    if (weather) weather.update(Math.min(0.25, frameGap), alt());   // the sky keeps its pace even when the frame rate drops (helping)
    if (!dragging && focus && now < focus.until) {
      const dLon = ((focus.lon - lon + 540) % 360) - 180;
      lon += dLon * Math.min(1, dt * 1.6); lat += (focus.lat - lat) * Math.min(1, dt * 1.6); vLon = 0;
    } else if (!dragging) {
      const spin = reduceMotion || alt() < 0.6 ? 0 : 0.035;                 // the slow turn stops once you're close
      lon += vLon * dt * 60 * 0.12; if (alt() > 1.2) lat += (15 - lat) * 0.004 * dt * 60; vLon += (spin - vLon) * 0.04;
    }
    if (lineGroup) {                                   // fade out as the street map's own borders take over up close
      const f = Math.max(0, Math.min(1, (alt() - 0.08) / 0.25));
      lineGroup.visible = f > 0.01; lineGroup.children.forEach((l) => (l.material.opacity = l.userData.op * f));
    }
    if (spotGroup) spotGroup.children.forEach((m) => (m.material.opacity = 0.4 + 0.15 * Math.sin(now / 900 + m.userData.phase)));
    if (pieceGroup) { pulse += dt; pieceGroup.children.forEach((l) => (l.material.opacity = piece && piece.state === "done" ? Math.max(0, 1 - (pulse - piece.doneAt) * 0.8) : 0.55 + 0.4 * Math.sin(pulse * 3))); }
    lat = Math.max(-70, Math.min(75, lat));
    lon = ((((lon + 180) % 360) + 360) % 360) - 180;              // keep it in -180..180 as the globe spins
    if (terrain) {
      SLOW("terrain", () => terrain.update(lon, lat, alt(), now));
      if (sat) SLOW("sat", () => sat.update(lon, lat, alt()));
      const ground = terrain.heightAt(lon, lat);                  // never inside a mountain
      if (alt() < ground + AMIN) zoom = 1 + ground + AMIN;
      if (now - liftScan > 1000) {                                 // lift what's drawn on the ground (roads and so on come and go)
        liftScan = now; SLOW("lift scan", () => terrain.scan(world));
        world.children.forEach((o) => { if (o.userData.glow) o.material.depthTest = TERRAIN.tLift.value <= 0; });   // the city glow lies over the hills
      }
    }
    tilt.rotation.x = lat * Math.PI / 180;
    world.rotation.y = -(lon + 90) * Math.PI / 180;
    pitch = Math.min(pitch, pitchMax()); if (pitch < 1e-4) pitch = 0;
    if (alt() > 0.45 && heading) heading = Math.abs(heading) < 0.01 ? 0 : heading * (1 - Math.min(1, dt * 3));   // far out, north comes back up
    camera.userData.pitch = pitch; camera.userData.heading = heading;
    if (pitch || heading) {                                  // over the point in view (0, 0, 1), leaning back and turned
      const a = alt(), sp = Math.sin(pitch), cp = Math.cos(pitch), fx = Math.sin(heading), fy = Math.cos(heading);
      camera.up.set(fx, fy, 0); camera.position.set(-fx * a * sp, -fy * a * sp, 1 + a * cp); camera.lookAt(0, 0, 1);
    } else { camera.up.set(0, 1, 0); camera.position.set(0, 0, zoom); camera.lookAt(0, 0, 0); }
    const near = Math.max(1e-5, Math.min(0.1, (alt() - (terrain ? terrain.heightAt(lon, lat) : 0)) * 0.3));
    if (Math.abs(camera.near - near) > near * 0.05) { camera.near = near; camera.updateProjectionMatrix(); }
    if (atmoMat) atmoMat.uniforms.k.value = (tier === "epic" ? 0.3 : 0.24) * Math.min(1, alt() / 0.4);   // a thin haze at the edge, not a glow
    if (traffic) traffic.update(dt);
    if (people) people.update(dt);
    if (performance.now() - sunAt > 20000) { sunAt = performance.now(); updateSun(); }   // the sunrise line creeps on
    if (lights) lights.update(alt());
    if (future) future.update(now, alt());
    if (currents) {
      currents.setWinds(weather && weather.winds ? weather.winds() : null);
      currents.setClouds(weather && weather.cloudTex ? weather.cloudTex() : null);
      currents.update(frameGap, alt());
    }
    { const fig = document.getElementById("globe"), close = alt() < 0.3; if (fig && close !== fig.classList.contains("close-in")) fig.classList.toggle("close-in", close); }
    if (local) { world.updateMatrixWorld(); camera.updateMatrixWorld(); const keep = SLOW("streets", () => local.update(dt, lon, lat, alt(), camera.aspect, scaleTag, camera, streetNames)); if (people) { people.setFade(keep, alt()); SLOW("dots", () => people.view(lon, lat, alt())); } world.updateMatrixWorld(); camera.updateMatrixWorld(); local.labels(camera, cityNames, lon, lat, alt(), camera.aspect); }
    SLOW("draw", () => renderer.render(scene, camera));
    // smoothness governor (Auto only). It counts late frames rather than averaging, because a
    // choppy 45 fps looks worse than a steady 30. Down: resolution first, then the tier. Up: after
    // ~30 s with no stutter, one step at a time, and straight back down if that step stutters.
    const gap = now - lastT; lastT = now;
    if (gap < 250) {                                             // ignore pauses (tab switches, scrolling away)
      frames++; tAcc += gap;
      if (gap > 1.6 * (1000 / fpsOf(tier))) slow++;
    }
    if (tAcc > 2000) {
      fps = Math.round((frames * 1000) / tAcc);
      const lateShare = slow / Math.max(1, frames);
      frames = 0; tAcc = 0; slow = 0;
      hud.querySelector(".fps").textContent = `${fps} fps`;
      if (mode === "auto" && !document.hidden) {
        if (lateShare > (probation > 0 ? 0.05 : 0.1)) {
          goodWindows = 0;
          if (probation > 0) { probation = 0; holdUntil = now + 300000; stepDown("Back to {t}: that was a bit much"); }
          else if (++lowWindows >= 2) { lowWindows = 0; stepDown("Dropped to {t} to keep it smooth"); }
        } else {
          lowWindows = 0;
          if (probation > 0) probation--;
          if (lateShare < 0.01 && ++goodWindows >= 15 && now > holdUntil) { goodWindows = 0; stepUp(); }
        }
      }
    }
  }

  // the city-light dots keep the same size on screen at any resolution (sized for 1.5 drawing pixels per screen pixel)
  const dotScale = () => { if (people && people.setPixelScale && renderer) people.setPixelScale(renderer.getPixelRatio() / 1.5); };
  function setPR() { renderer.setPixelRatio(Math.min(devicePixelRatio || 1, TIERS[tier].dpr) * dprScale); resize(); dotScale(); }
  function stepDown(msg) {
    if (dprScale > 0.75) { dprScale = 0.75; setPR(); return; }
    if (tier === "low") return;
    tier = ORDER[ORDER.indexOf(tier) - 1]; dprScale = 1; note(msg.replace("{t}", TIERS[tier].label)); build();
  }
  function stepUp() {
    if (dprScale < 1) { dprScale = 1; setPR(); probation = 3; return; }
    if (ORDER.indexOf(tier) >= ORDER.indexOf(ceiling)) return;
    tier = ORDER[ORDER.indexOf(tier) + 1]; dprScale = 0.75; probation = 3; build();   // new tier starts at reduced resolution
  }
  // help.js tells the globe when this device starts or stops simulating
  window.addEventListener("simhorde:helping", (e) => {
    if (!!e.detail === helping) return;
    helping = !!e.detail; ceiling = helping ? "low" : autoTier;
    if (helping) beforeHelp = tier;
    if (mode !== "auto") return setHud();
    const next = helping ? "low" : (beforeHelp || autoTier);     // back to where it had settled, not the top
    goodWindows = lowWindows = probation = 0; holdUntil = 0;
    if (next !== tier) { tier = next; dprScale = 1; if (helping) note("Globe on Low while this device helps"); build(); } else setHud();
  });

  let noteT = 0;
  function note(msg) {
    const el = hud.querySelector(".note"); el.textContent = msg; el.hidden = false;
    clearTimeout(noteT); noteT = setTimeout(() => (el.hidden = true), 4000);
  }

  /* --- the world's happiness */
  // quick: a scenario playing back month by month (the lights recolour at once; the land and borders stay as they are)
  async function setWorld(g, opts = {}) {
    worldData = { nations: g.nations, sea: g.sea };
    tdata.globe = g; tdata.instant = !!opts.quick; if (traffic && tdata.cities) traffic.setData(tdata);
    if (lights && lights.setGlow) lights.setGlow(g.nations);
    if (future) future.set(g.projects);
    if (currents) currents.setWorld(g);
    setEnso(g.enso);
    if (land) land.setWorld(g);
    if (moon) moon.setWorld(g);
    refreshPeople(!!opts.quick);
    drawSpots();
    if (!tex || (opts.quick && base)) return;
    if (painting) { repaintQueued = true; return; }
    await repaintBase();
  }
  async function repaintBase() {
    painting = true;
    const cv = tex.image;
    const p = await paintBase(tier, cv.width, cv.height, worldData);
    cv.getContext("2d").drawImage(p.cv, 0, 0); base = p.cv; tex.needsUpdate = true;
    painting = false;
    if (repaintQueued) { repaintQueued = false; setWorld({ nations: worldData.nations }); }
  }
  // NASA's picture of the planet arrived: paint it in under the borders
  // (if it arrives while the globe is being built, the build checks for it when done: Dec 19, 2026, the embedded globe
  // on other sites stayed on the plain dark map because the picture came in mid-build and the repaint was skipped)
  window.addEventListener("simhorde:imagery", () => { if (!tex || !worldData || building) return; if (painting) repaintQueued = true; else repaintBase(); });

  /* --- input */
  const el = canvasWrap;
  let px0 = 0, py0 = 0, moved = 0;
  el.addEventListener("pointerdown", (e) => {
    dragging = true; moved = 0; px0 = e.clientX; py0 = e.clientY; el.setPointerCapture(e.pointerId);
    tilting = e.button === 2 || e.ctrlKey || e.shiftKey;          // right-drag (or Ctrl/Shift-drag) tilts and turns
  });
  el.addEventListener("contextmenu", (e) => e.preventDefault());
  el.addEventListener("pointermove", (e) => {
    if (dragging) {
      const dx = e.clientX - px0, dy = e.clientY - py0; px0 = e.clientX; py0 = e.clientY; moved += Math.abs(dx) + Math.abs(dy);
      if (tilting) {
        pitch = Math.max(0, Math.min(pitchMax(), pitch - dy * 0.006)); heading = (heading - dx * 0.006) % (2 * Math.PI);
        if (pitchMax() === 0) tipHint();
        return;
      }
      const k = 0.2 * Math.min(1.4, alt() / 3.0), ch = Math.cos(heading), sh = Math.sin(heading);
      const east = -dx * ch + dy * sh, north = dx * sh + dy * ch;      // the drag, turned with the view
      lon += east * k / Math.max(0.2, Math.cos(lat * Math.PI / 180) ** (alt() < 0.5 ? 1 : 0)); lat += north * k; vLon = east * k * 0.6;
    } else hover(e);
  });
  let tapT = 0, tapX = 0, tapY = 0;
  const street = (e) => { zoomBy(0.35, e.clientX, e.clientY); };
  el.addEventListener("pointerup", (e) => {
    dragging = false; tilting = false;
    if (moved < 6 && e.button === 0 && alt() < MEET_ALT) { hover(e); meet(e); }
    if (e.pointerType !== "mouse" && moved < 12) {          // double-tap on phones and tablets
      const now = performance.now();
      if (now - tapT < 350 && Math.hypot(e.clientX - tapX, e.clientY - tapY) < 40) { tapT = 0; street(e); return; }
      tapT = now; tapX = e.clientX; tapY = e.clientY; hover(e);
    }
  });
  el.addEventListener("dblclick", (e) => { e.preventDefault(); street(e); });
  el.addEventListener("pointerleave", () => { tip.hidden = true; });
  // where on Earth a point on screen is (or null off the globe)
  function lonLatAt(x, y) {
    if (!earth) return null;
    const r = el.getBoundingClientRect();
    v2.set(((x - r.left) / r.width) * 2 - 1, -((y - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(v2, camera);
    const h = ray.intersectObject(earth)[0];
    if (!h) return null;
    const p = earth.worldToLocal(h.point.clone()).normalize();
    return [((Math.atan2(p.z, -p.x) * 180 / Math.PI - 180 + 540) % 360) - 180, Math.asin(p.y) * 180 / Math.PI];
  }
  // zoom by changing the height over the ground, so it slows down as you get close, toward where you point.
  // It never leaves the globe: close up, the people and their cars are drawn on it (local.js).
  let hintT = 0;
  function tipHint() {
    if (performance.now() - hintT < 3000) return; hintT = performance.now();
    tip.textContent = "Zoom in closer to tilt"; tip.style.left = px0 - el.getBoundingClientRect().left + "px"; tip.style.top = py0 - el.getBoundingClientRect().top + "px"; tip.hidden = false;
  }
  const AMIN = 0.00035, AMAX = 5;                                // about 2 km up, to far out
  function zoomBy(f, x, y) {
    const a0 = alt(), a1 = Math.max(AMIN, Math.min(AMAX, a0 * f));
    if (a1 === a0) return;
    const r = el.getBoundingClientRect(), at = x != null ? lonLatAt(x, y) : null;
    if (at && a1 < a0) {                                          // keep the spot under the pointer roughly where it is
      const g = 1 - a1 / a0, dLon = ((((at[0] - lon) % 360) + 540) % 360) - 180;   // the short way round, whatever lon has spun to
      lon += dLon * g; lat += (at[1] - lat) * g; vLon = 0; focus = null;
    }
    zoom = 1 + a1;
  }
  el.addEventListener("wheel", (e) => { e.preventDefault(); zoomBy(1 + Math.sign(e.deltaY) * 0.14, e.clientX, e.clientY); }, { passive: false });
  // two-finger pinch on phones and tablets, with the same carry-on into the map. The zoom follows the fingers
  // continuously (before Dec 17, 2026 it only moved in 4% jumps, which felt like stutter on a tablet, and the small
  // movements between the jumps were read as tilting and turning). Once the fingers have moved a little, the gesture
  // is settled for as long as they stay down: a pinch zooms; moving both fingers up or down together tilts, and
  // twisting turns.
  const touches = new Map(); let pinch0 = 0, mid0 = 0, ang0 = 0, gesture = null, d0 = 0, my0 = 0, a0g = 0;
  el.addEventListener("pointerdown", (e) => { if (e.pointerType === "touch") touches.set(e.pointerId, [e.clientX, e.clientY]); });
  el.addEventListener("pointermove", (e) => {
    if (!touches.has(e.pointerId)) return;
    touches.set(e.pointerId, [e.clientX, e.clientY]);
    if (touches.size === 2) {
      const [a, b] = [...touches.values()], d = Math.hypot(a[0] - b[0], a[1] - b[1]);
      const mx = (a[0] + b[0]) / 2, my = (a[1] + b[1]) / 2, ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
      if (!pinch0) { pinch0 = d; d0 = d; my0 = my; a0g = ang; gesture = null; }
      else {
        if (!gesture) {
          const spread = Math.abs(d - d0), slide = Math.abs(my - my0), twist = Math.abs(Math.atan2(Math.sin(ang - a0g), Math.cos(ang - a0g))) * d / 2;
          if (Math.max(spread, slide, twist) > 12) gesture = spread >= Math.max(slide, twist) ? "zoom" : "tilt";
        }
        if (gesture === "zoom" && d > 0) zoomBy(pinch0 / d, mx, my);
        else if (gesture === "tilt") { pitch = Math.max(0, Math.min(pitchMax(), pitch - (my - mid0) * 0.008)); heading += Math.atan2(Math.sin(ang - ang0), Math.cos(ang - ang0)); }
        pinch0 = d;
      }
      mid0 = my; ang0 = ang;
      dragging = false;
    }
  });
  const lift = (e) => { touches.delete(e.pointerId); if (touches.size < 2) { pinch0 = 0; gesture = null; } };
  el.addEventListener("pointerup", lift); el.addEventListener("pointercancel", lift);
  // coming back up out of the map: look at the same place
  window.addEventListener("simhorde:focus", (e) => {
    const d = e.detail || {}; if (d.lon == null) return;
    zoom = 1.9; vLon = 0; pitch = 0; heading = 0; lon = d.lon; lat = Math.max(-60, Math.min(70, d.lat));
    focus = { lon, lat, until: performance.now() + 4000 };
  });
  el.addEventListener("keydown", (e) => {
    if (e.shiftKey && e.key.startsWith("Arrow")) {                // Shift + arrows: tilt and turn
      if (e.key === "ArrowUp") pitch = Math.min(pitchMax(), pitch + 0.1); else if (e.key === "ArrowDown") pitch = Math.max(0, pitch - 0.1);
      else heading += e.key === "ArrowLeft" ? 0.15 : -0.15;
      e.preventDefault(); return;
    }
    if (e.key === "n" || e.key === "N") { pitch = 0; heading = 0; e.preventDefault(); return; }   // straight down, north up
    const s = 6; if (e.key === "ArrowLeft") lon -= s; else if (e.key === "ArrowRight") lon += s; else if (e.key === "ArrowUp") lat += s; else if (e.key === "ArrowDown") lat -= s;
    else if (e.key === "+" || e.key === "=") zoomBy(0.9); else if (e.key === "-") zoomBy(1.15); else return;
    e.preventDefault(); vLon = 0;
  });

  const ray = new THREE.Raycaster(), v2 = new THREE.Vector2();
  let hitId = null, hoverLL = null;
  // meeting people: close in, a click on the land shows a few of the simulated people who live right there, with the
  // lives identities.py gives them (invented details; their mood is one of the simulation's own people)
  let peopleBox = null;
  const MEET_ALT = 0.06;
  async function meet(e) {
    if (!hitId || !hoverLL || alt() > MEET_ALT) return;
    const r = el.getBoundingClientRect(), [lo, la] = hoverLL;
    if (!peopleBox) {
      peopleBox = document.createElement("div"); peopleBox.className = "gpeople"; peopleBox.setAttribute("role", "dialog"); peopleBox.setAttribute("aria-label", "People here");
      tip.parentNode.appendChild(peopleBox);
      peopleBox.addEventListener("pointerdown", (ev) => ev.stopPropagation());
      peopleBox.addEventListener("click", (ev) => { if (ev.target.closest(".gp-x")) peopleBox.hidden = true; });
      el.addEventListener("pointerdown", () => { if (peopleBox) peopleBox.hidden = true; });
    }
    peopleBox.style.left = Math.min(r.width - 170, Math.max(170, e.clientX - r.left)) + "px";
    peopleBox.style.top = Math.max(12, e.clientY - r.top + 16) + "px";
    peopleBox.innerHTML = `<button class="gp-x" type="button" aria-label="Close">×</button><p class="gp-load">Finding people here…</p>`;
    peopleBox.hidden = false; tip.hidden = true;
    let j = null;
    try { j = await fetch(`/api/v1/people?c=${encodeURIComponent(hitId)}&lat=${la.toFixed(4)}&lon=${lo.toFixed(4)}&n=3`).then((x) => x.json()); } catch { /* offline */ }
    const ps = (j && j.people) || [];
    if (!ps.length) { peopleBox.innerHTML = `<button class="gp-x" type="button" aria-label="Close">×</button><p class="gp-load">No one to meet here right now (the world may be between months).</p>`; return; }
    const one = (q) => `<li><b>${q.age}, ${esc(q.work)}</b><span>${esc(q.home)}${q.near ? `, near ${esc(q.near)}` : ""}</span>` +
      `<span class="gp-mood">Happiness ${q.happiness.toFixed(1)} / 10, ${esc(q.how)}${q.notes.length ? "; " + esc(q.notes.join(", ")) : ""}</span><i>${esc(q.id)}</i></li>`;
    peopleBox.innerHTML = `<button class="gp-x" type="button" aria-label="Close">×</button><p class="gp-h">People here <i>simulated</i></p><ol>${ps.map(one).join("")}</ol>` +
      `<p class="gp-note">${esc(ps[0].note)}</p>`;
  }
  // development: night lights against the start, the newest technology era reached, projects being built or open (future.js)
  function futureText(n, id) {
    let t = "";
    if (n.glow != null && Math.abs(n.glow - 1) > 0.1) t += `<br>Night lights ${n.glow >= 1 ? n.glow.toFixed(n.glow < 10 ? 1 : 0) + "× brighter" : (1 / n.glow).toFixed(n.glow > 0.1 ? 1 : 0) + "× dimmer"} than at the start`;
    if (n.tech) t += `<br>Technology: ${esc(n.tech)} <span style="opacity:.6">(game rule)</span>`;
    const ps = ((tdata.globe && tdata.globe.projects) || []).filter((p) => p[5] === id);
    if (ps.length) t += "<br>" + ps.slice(0, 3).map((p) => esc(p[1]) + (p[4] ? "" : " (being built)")).join("<br>") + (ps.length > 3 ? `<br>and ${ps.length - 3} more projects` : "");
    return t;
  }
  function hover(e) {
    hitId = null;
    if (!earth) return;
    const r = el.getBoundingClientRect();
    v2.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(v2, camera);
    const hit = ray.intersectObject(earth)[0];
    if (!hit) { tip.hidden = true; return; }
    const p = earth.worldToLocal(hit.point.clone()).normalize();
    const la = Math.asin(p.y) * 180 / Math.PI, phi = Math.atan2(p.z, -p.x) * 180 / Math.PI, lo = ((phi - 180 + 540) % 360) - 180;
    hoverLL = [lo, la];
    if (worldData && hoverFeats) {
      let hit = null;
      for (const [id, rings] of hoverFeats) {
        const nv = worldData.nations[id];
        if (nv && rings.some((r) => insideFlat(lo, la, r))) { hit = nv; hitId = id; break; }
      }
      if (hit) {
        const flags = [hit.conflict ? conflictText(hit) : "", hit.protests ? "protests" : ""].filter(Boolean);
        tip.innerHTML = `<b>${esc(hit.name)}</b> <i style="opacity:.6">simulated</i><br>${esc(hit.gov)}: ${esc(hit.ruling)} hold${/^the ruling|^the armed|^the opposition/.test(hit.ruling) ? "s" : ""} power<br>Happiness ${hit.happiness.toFixed(1)} / 10` + (hit.survey != null ? ` <span style="opacity:.6">(real surveys at the start: ${hit.survey.toFixed(1)}, on their own scale)</span>` : "") + futureText(hit, hitId) + (flags.length ? `<br>${flags.join(", ")}` : "") + (hit.netmig != null ? `<br>Migration ${hit.netmig > 0 ? "+" : ""}${hit.netmig.toFixed(1)} per 1,000 a year` + (hit.netmig_real != null ? ` <span style="opacity:.6">(real: ${hit.netmig_real > 0 ? "+" : ""}${hit.netmig_real.toFixed(1)})</span>` : "") : "") + (hit.detail && hit.detail !== "Low" ? `<br><span style="opacity:.6">Simulated at ${esc(hit.detail)} detail</span>` : "") + (hit.spotlight ? `<br>In the spotlight: volunteers' computing power is on this country this month` : "") + (hit.mediation ? `<br>Mediators in talks, aid arriving` : hit.aid ? `<br>International aid arriving` : "") + (hit.debt != null && hit.debt > 0 ? `<br>Public debt ${hit.debt}% of GDP` + (hit.deficit > 0 ? `, deficit ${hit.deficit.toFixed(1)}%` : hit.deficit < 0 ? `, surplus ${(-hit.deficit).toFixed(1)}%` : "") + (hit.austerity ? " (spending cuts after a debt crisis)" : "") : "") + (alt() < MEET_ALT ? `<br><span style="opacity:.6">Click to meet people who live here</span>` : `<br><span style="opacity:.6">Zoom in, or double-click, to see its people and traffic</span>`);
      } else if (Math.abs(la) < 80) { tip.hidden = true; return; }
      tip.style.left = e.clientX - r.left + "px"; tip.style.top = e.clientY - r.top + "px"; tip.hidden = false;
      return;
    }
    tip.hidden = true;
  }
  // who a country is fighting: the states it is at war with, and fighting at home (a civil war when it's a major
  // one, 1,000+ deaths a year), with the armed groups named where the conflict data names them
  // the conflict data's short names for armed groups, spelled out (left as they are when unsure)
  const GROUPS = {
    IS: "Islamic State", JAS: "Boko Haram (JAS)", IPOB: "Indigenous People of Biafra", TTP: "Pakistani Taliban (TTP)",
    BRAS: "Baloch separatist alliance (BRAS)", HGB: "Hafiz Gul Bahadur group", IMP: "Ittehad-ul-Mujahideen Pakistan",
    RSF: "Rapid Support Forces (RSF)", "SPLM/A-North": "SPLM-North", AFC: "M23 alliance (AFC)", OLA: "Oromo Liberation Army",
    Fano: "Fano militias", "CPI-Maoist": "Maoist rebels (CPI-Maoist)", OPM: "Free Papua Movement", FLA: "Azawad Liberation Front",
    JNIM: "al-Qaeda's JNIM", CPP: "Communist Party / New People's Army", "FDLR-FOCA": "FDLR (Rwandan Hutu rebels)",
    "SPLM/A - IO": "SPLM-In Opposition", PKK: "Kurdistan Workers' Party (PKK)", STC: "Southern Transitional Council",
    NRF: "National Resistance Front", "FLEC-FAC-TN": "Cabinda separatists (FLEC)", CPC: "Coalition of Patriots for Change",
    EMBF: "FARC dissidents (EMBF)", "FARC-EMC": "FARC dissidents (EMC)", ELN: "National Liberation Army (ELN)",
    PIJ: "Palestinian Islamic Jihad", PRC: "Popular Resistance Committees", KIO: "Kachin Independence Organisation",
    KNPP: "Karenni National Progressive Party", KNU: "Karen National Union", NUG: "National Unity Government",
    ULA: "Arakan Army (ULA)", PSLF: "Ta'ang rebels (PSLF)", "Forces of the Presidential Leadership Council": "Presidential Leadership Council forces",
  };
  function conflictText(n) {
    const list = (xs) => (xs.length < 2 ? xs.join("") : xs.slice(0, -1).join(", ") + " and " + xs[xs.length - 1]);
    const home = n.civil ? (n.conflict_level === 2 ? "civil war" : "armed conflict at home") + (n.groups && n.groups.length ? " (against " + list(n.groups.map((g) => esc(GROUPS[g] || g))) + ")" : "") : "";
    const out = n.war_with && n.war_with.length ? "at war with " + list(n.war_with.map((x) => esc(x.replace(/^the /i, "the ")))) + (home ? "; " + home : "") : home || "armed conflict";
    return `<span style="color:#ff8a80">${out.charAt(0).toUpperCase() + out.slice(1)}</span>`;
  }
  // ---- what this device is simulating right now, lit up on the globe
  let piece = null, pieceGroup = null, focus = null, pulse = 0;
  const tag = document.getElementById("pieceTag");
  window.simhordeGlobe = { view: () => ({ lon, lat, alt: alt(), pitch, heading }), pick: (x, y) => lonLatAt(x, y), cam: () => ({ pos: camera.position.toArray(), up: camera.up.toArray(), zoom }), moon: () => moon && moon.info(), moonHold: (d) => moon && moon.hold(d), sky: (lat) => weather && weather.peek(lat), ocean: () => oceanStats(), scene: () => scene, renderer: () => renderer, go: (lo, la, a, p, h) => { lon = lo; lat = la; zoom = 1 + a; vLon = 0; focus = null; if (p != null) pitch = p; if (h != null) heading = h; } };   // for checking the view
  const scaleTag = document.getElementById("scaleTag");
  const cityNames = document.createElement("div"); cityNames.className = "city-names"; cityNames.hidden = true; cityNames.setAttribute("aria-hidden", "true"); canvasWrap.after(cityNames);
  const streetNames = document.createElement("div"); streetNames.className = "street-names"; streetNames.hidden = true; streetNames.setAttribute("aria-hidden", "true"); cityNames.after(streetNames);
  const D = Math.PI / 180;
  const v3 = (lo, la, r) => { const phi = (lo + 180) * D, a = la * D; return new THREE.Vector3(-Math.cos(phi) * Math.cos(a) * r, Math.sin(a) * r, Math.sin(phi) * Math.cos(a) * r); };
  async function numsFor(codes) {
    tdata.base = tdata.base || (await fetch("/scenario/base.json").then((r) => r.json()).catch(() => null));
    const by = {}; for (const n of (tdata.base && tdata.base.nations) || []) by[n.c] = n.num;
    return [...new Set(codes.map((c) => by[c]).filter(Boolean))];
  }
  function drawPiece() {
    if (pieceGroup && pieceGroup.parent) pieceGroup.parent.remove(pieceGroup);
    pieceGroup = null;
    if (!piece || !piece.nums || !world || !hoverFeats) return;
    pieceGroup = new THREE.Group();
    const want = new Set(piece.nums);
    for (const [id, rings] of hoverFeats) {
      if (!want.has(id)) continue;
      for (const ring of rings) {                    // rings are flat: lon, lat, lon, lat...
        if (ring.length < 8) continue;
        const pts = []; for (let i = 0; i < ring.length; i += 2) pts.push(v3(ring[i], ring[i + 1], 1.004));
        pieceGroup.add(new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color: 0x7ee8ff, transparent: true, opacity: 0.9, depthWrite: false })));
      }
    }
    world.add(pieceGroup);
  }
  function centreOf(nums) {
    let best = null, size = 0;
    for (const [id, rings] of hoverFeats || []) if (nums.includes(id)) for (const r of rings) if (r.length > size) { size = r.length; best = r; }
    if (!best) return null;
    let a = 180, b = -180, c = 90, d = -90;
    for (let i = 0; i < best.length; i += 2) { a = Math.min(a, best[i]); b = Math.max(b, best[i]); c = Math.min(c, best[i + 1]); d = Math.max(d, best[i + 1]); }
    return { lon: (a + b) / 2, lat: Math.max(-50, Math.min(60, (c + d) / 2)) };
  }
  window.addEventListener("simhorde:piece", async (e) => {
    const d = e.detail || {};
    if (d.state === "run") {
      const nums = await numsFor(d.codes || []);
      piece = { state: "run", nums, level: d.level };
      pulse = 0; drawPiece();
      const c = centreOf(nums);
      if (c && !reduceMotion) focus = { lon: c.lon, lat: c.lat, until: performance.now() + 9000 };
      const names = nums.map((n) => (worldData && worldData.nations[n] && worldData.nations[n].name) || null).filter(Boolean);
      if (tag) {
        tag.hidden = false;
        tag.textContent = names.length ? `This ${d.level && d.level !== "Low" ? `${d.level.toLowerCase()}-detail ` : ""}piece: ${names.length <= 3 ? names.join(", ") : `${names.slice(0, 3).join(", ")} and ${names.length - 3} more`}`
          : "Simulating a piece of the world";
      }
    } else if (d.state === "done" && piece) {
      piece.state = "done"; piece.doneAt = pulse;
      if (tag) tag.textContent = d.advanced ? "Sent back. The world moved on to the next month." : "Sent back to the world.";
    } else if (d.state === "idle") {
      piece = null; drawPiece(); if (tag) tag.hidden = true;
    }
  });

  // ---- on a phone, the map's notes fold away behind a button so they don't cover the globe
  const capBtn = document.getElementById("capBtn"), globeFig = document.getElementById("globe");
  if (capBtn && globeFig) capBtn.addEventListener("click", () => {
    const open = globeFig.classList.toggle("cap-open");
    capBtn.setAttribute("aria-expanded", String(open)); capBtn.textContent = open ? "Hide notes" : "About this map";
  });

  // ---- clouds (on from the start; the box turns them off)
  const wxLabel = document.getElementById("wxToggle"), wxBox = document.getElementById("wxBox");
  function setWeather(on) {
    weatherOn = !!on;
    if (weatherOn && !weather && world) weather = addWeather(world, cheapSky(), renderer, tier, () => tdata.globe && tdata.globe.date);
    if (weather) weather.setShown(weatherOn);          // off only hides them; the same sky comes back
  }
  if (wxBox) wxBox.addEventListener("change", () => setWeather(wxBox.checked));


  // ---- full screen: the globe and its controls together
  const room = document.getElementById("room"), fsBtn = document.getElementById("fsBtn");
  if (fsBtn && room && room.requestFullscreen) {
    fsBtn.addEventListener("click", () => (document.fullscreenElement ? document.exitFullscreen() : room.requestFullscreen()).catch(() => {}));
    document.addEventListener("fullscreenchange", () => {
      const on = document.fullscreenElement === room;
      fsBtn.textContent = on ? "Exit full screen" : "Full screen"; fsBtn.setAttribute("aria-pressed", String(on));
      setTimeout(resize, 60);
    });
  } else if (fsBtn) fsBtn.hidden = true;

  let hoverFeats = null;
  loadLayer("countries_low").then((f) => { hoverFeats = f; tdata.shapes = new Map(f); refreshPeople(true); drawSpots(); });

  // ---- the spotlight: a soft beam over each country (rated 7.5 or below) that volunteers' devices are watching this month
  let spotGroup = null, spotTex = null;
  // A country whose regions got volunteers' computing power this month glows along its border, in its own
  // happiness colour (the same colours as the meter), pulsing slowly.
  let spotBuild = 0;
  async function drawSpots() {
    const my = ++spotBuild;
    if (spotGroup) { world && world.remove(spotGroup); spotGroup.traverse((o) => { o.geometry && o.geometry.dispose(); o.material && o.material.dispose(); }); spotGroup = null; }
    const ns = worldData && worldData.nations; if (!ns || !world) return;
    const lit = Object.keys(ns).filter((k) => ns[k] && ns[k].spotlight);
    if (!lit.length) return;
    let feats = null;
    try { feats = await loadLayer(tier === "low" ? "countries_low" : "countries"); } catch (e) { feats = hoverFeats; }
    if (my !== spotBuild || !feats || !world) return;
    if (!spotTex) {                                                // across the band: clear, bright line in the middle, clear
      const c = document.createElement("canvas"); c.width = 64; c.height = 4;
      const g = c.getContext("2d"), gr = g.createLinearGradient(0, 0, 64, 0);
      gr.addColorStop(0, "rgba(255,255,255,0)"); gr.addColorStop(0.42, "rgba(255,255,255,0.55)"); gr.addColorStop(0.5, "rgba(255,255,255,1)");
      gr.addColorStop(0.58, "rgba(255,255,255,0.55)"); gr.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = gr; g.fillRect(0, 0, 64, 4); spotTex = new THREE.CanvasTexture(c);
    }
    const group = new THREE.Group(), D = Math.PI / 180, R = 1.0008, Wd = 0.0022;
    const p3 = (lo, la) => { const phi = (lo + 180) * D, a = la * D, c = Math.cos(a); return new THREE.Vector3(-Math.cos(phi) * c * R, Math.sin(a) * R, Math.sin(phi) * c * R); };
    for (const k of lit) {
      const rings = (feats.find(([id]) => id === k) || [])[1]; if (!rings) continue;
      const pos = [], uv = [], idx = [];
      for (const r of rings) {
        const n = r.length / 2; if (n < 4) continue;
        const pts = []; for (let i = 0; i < n; i++) pts.push(p3(r[2 * i], r[2 * i + 1]));
        const base = pos.length / 3;
        for (let i = 0; i < n; i++) {
          const a = pts[(i - 1 + n) % n], b = pts[(i + 1) % n], p = pts[i];
          const side = new THREE.Vector3().subVectors(b, a).cross(p).normalize().multiplyScalar(Wd);
          if (!isFinite(side.x)) side.set(0, 0, 0);
          pos.push(p.x + side.x, p.y + side.y, p.z + side.z, p.x - side.x, p.y - side.y, p.z - side.z);
          uv.push(0, 0, 1, 0);
          const j = (i + 1) % n, A = base + 2 * i, B = base + 2 * j;
          idx.push(A, A + 1, B, B, A + 1, B + 1);
        }
      }
      if (!pos.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
      const h = ns[k].happiness;
      const m = new THREE.Mesh(g, new THREE.MeshBasicMaterial({ map: spotTex, color: new THREE.Color(h == null ? "rgb(240,240,240)" : happyColor(h)),
        transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: 0.5 }));   // normal blending: its own colour, never washing out to white
      m.renderOrder = 2; m.userData.phase = Math.random() * 6.28;
      group.add(m);
    }
    if (my !== spotBuild) return;
    world.add(group); spotGroup = group;
  }
  const insideFlat = inRing;
  function inside(x, y, ring) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  }

  // the browser, not the page, decides which graphics card draws: show how to switch it (computers only)
  const sw = hud.querySelector(".gpu-switch"), swp = root.querySelector(".gpu-help");
  if (sw && swp) {
    if (handheld) sw.hidden = true;
    fillGpuHelp(swp, gpu.name);
    sw.addEventListener("click", () => { const open = swp.hidden; swp.hidden = !open; sw.setAttribute("aria-expanded", String(open)); });
  }
  hud.querySelectorAll("button[data-q]").forEach((b) => b.addEventListener("click", () => {
    mode = b.dataset.q;
    const next = mode === "auto" ? ceiling : mode; dprScale = 1; probation = 0; goodWindows = lowWindows = 0;
    if (next !== tier) { tier = next; build(); } else setHud();
  }));
  new ResizeObserver(resize).observe(canvasWrap);
  new IntersectionObserver((es) => { visible = es[0].isIntersecting; }).observe(root);
  document.addEventListener("visibilitychange", () => { lastT = performance.now(); frames = 0; tAcc = 0; });

  setHud();
  build();
  return { setWorld };
}
