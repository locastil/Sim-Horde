// The simulated satellite picture (Dec 18, 2026): the real ground (the sharp cloudless picture the globe already uses)
// changed by the simulated world, the same way the clouds are a real sky that the simulation then runs.
//  - seasons: real monthly ground colour (NASA's MISR natural-colour reflectance, each month averaged over 2006-2015,
//    via NASA GIBS) against the high-summer look of the base picture, so the ground greens, browns and whitens with the
//    simulated month: season/cMM.png (colour change, 128 = none, 40 steps to a doubling; mostly brightness, smoothed) and season/sMM.png (snow).
//  - warming: spring snow cover shrinks about 8% per degree of global warming (Mudryk et al. 2020, CMIP6); the thinnest
//    snow goes first. Warming is the simulated year's (skysim.js), counted from the pictures' 2010.
//  - dry and wet seasons: the simulation's El Nino / La Nina droughts brown a country's vegetation, its rains green it.
//  - cities: built-up land spreads around the real night lights where the simulated economy has grown (the same glow
//    as the night lights) and fades back where it has collapsed.
//  - urban sprawl (Dec 20, 2026): cities also spread outward into the land around them, patchily, as far as the
//    economy has grown, and the simulated world's new cities appear as built-up land (sprawl.js).
//  - farmland back to forest: once lab-grown food reaches a country (a technology era, a game rule), its fields slowly
//    regrow, over about 50 years.
// The rising sea is painted into the base picture itself (globe.js).
import * as THREE from "/vendor/three.min.js";
import { countryIds } from "/lights.js";
import { warmingAt } from "/skysim.js";
import { sprawlTex, setSprawlProjects, SPRAWL_GLSL } from "/sprawl.js";

const SW = 2048, SH = 1024;
const LIGHTS = "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0"
  + "&LAYERS=VIIRS_Black_Marble&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=2048&HEIGHT=1024&FORMAT=image/jpeg&TIME=2016-01-01";
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const loader = new THREE.TextureLoader().setCrossOrigin("anonymous");
const cache = {};
function tex(url) {
  return cache[url] || (cache[url] = new Promise((ok) => loader.load(url, (t) => { t.colorSpace = THREE.NoColorSpace; t.minFilter = t.magFilter = THREE.LinearFilter; t.generateMipmaps = false; ok(t); }, undefined, () => ok(null))));
}
const blank = (() => { const t = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1); t.needsUpdate = true; return t; })();
const black = (() => { const t = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); t.needsUpdate = true; return t; })();

export function addLand(m) {
  const U = {
    uSeaA: { value: blank }, uSeaB: { value: blank }, uSnowA: { value: black }, uSnowB: { value: black }, uMix: { value: 0 },
    uState: { value: blank }, uCity: { value: black }, uWarm: { value: 0 }, uOn: { value: 0 }, uSprawl: { value: sprawlTex },
  };
  // the countries' state, painted into a picture of the planet: red = wet (above 128) or dry (below), green = the
  // economy's growth since the start (as the night lights: 128 = as at the start, 20 steps to a doubling), blue = years
  // since lab-grown food arrived (0-50 years over 0-255)
  const sc = document.createElement("canvas"); sc.width = SW; sc.height = SH;
  const sg = sc.getContext("2d"), simg = sg.createImageData(SW, SH);
  const stateTex = new THREE.CanvasTexture(sc); stateTex.colorSpace = THREE.NoColorSpace; stateTex.minFilter = stateTex.magFilter = THREE.LinearFilter; stateTex.generateMipmaps = false;
  let ids = null, pendingN = null;
  countryIds().then((r) => { ids = r; if (ids && pendingN) paint(pendingN); });
  function paint(nations) {
    if (!ids) { pendingN = nations; return; }
    const R = new Uint8Array(1024).fill(128), G = new Uint8Array(1024).fill(128), B = new Uint8Array(1024);
    ids.nums.forEach((num, k) => {
      const n = nations && nations[num]; if (!n) return;
      R[k] = Math.max(0, Math.min(255, Math.round(128 + 255 * ((n.wet || 0) - (n.dry || 0)))));
      if (n.glow > 0) G[k] = Math.max(0, Math.min(255, Math.round(128 + 20 * Math.log2(n.glow))));
      B[k] = Math.max(0, Math.min(255, Math.round(255 * Math.min(1, (n.regrow || 0) / 50))));
    });
    // the country map is 2048 x 1024 too, north at the top, as the canvas (no flip needed)
    const o = simg.data, I = ids.idx;
    for (let i = 0, p = 0; i < I.length; i++, p += 4) { o[p] = R[I[i]]; o[p + 1] = G[I[i]]; o[p + 2] = B[I[i]]; o[p + 3] = 255; }
    sg.putImageData(simg, 0, 0); stateTex.needsUpdate = true; U.uState.value = stateTex; U.uOn.value = 1;
  }
  tex(LIGHTS).then((t) => { if (t) U.uCity.value = t; });
  let month = -1, fade = null;
  async function setMonth(mi) {
    if (mi === month) return;
    const first = month < 0; month = mi;
    const mm = String(mi + 1).padStart(2, "0");
    const [c, s] = await Promise.all([tex(`/season/c${mm}.png`), tex(`/season/s${mm}.png`)]);
    if (!c || !s || mi !== month) return;
    if (first) { U.uSeaA.value = U.uSeaB.value = c; U.uSnowA.value = U.uSnowB.value = s; U.uMix.value = 1; return; }
    U.uSeaA.value = U.uSeaB.value; U.uSnowA.value = U.uSnowB.value; U.uSeaB.value = c; U.uSnowB.value = s; U.uMix.value = 0;
    const t0 = performance.now(); cancelAnimationFrame(fade);
    const step = () => { U.uMix.value = Math.min(1, (performance.now() - t0) / 4000); if (U.uMix.value < 1) fade = requestAnimationFrame(step); };
    fade = requestAnimationFrame(step);                     // a new month: four seconds from one to the next
  }
  const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : () => "";
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    Object.assign(sh.uniforms, U);
    sh.fragmentShader = `uniform sampler2D uSeaA, uSeaB, uSnowA, uSnowB, uState, uCity; uniform float uMix, uWarm, uOn;\n` + SPRAWL_GLSL + sh.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
  #ifdef USE_MAP
  if (uOn > 0.5) {
    vec2 q = vMapUv;
    vec3 col = diffuseColor.rgb;
    // the season: the month's real colour against the picture's own summer (computed on screen colours, so squared
    // for the light the shader works in)
    // what lies on the ground now: snow, less of it as the world warms (the thinnest first: 8% a degree)
    float sn0 = mix(texture2D(uSnowA, q).r, texture2D(uSnowB, q).r, uMix);
    float cut = clamp(0.08 * uWarm, 0.0, 0.9);
    float sn = clamp((sn0 - cut) / (1.0 - cut), 0.0, 1.0);
    vec3 ratio = clamp(exp2((mix(texture2D(uSeaA, q).rgb, texture2D(uSeaB, q).rgb, uMix) * 255.0 - 128.0) / 40.0), 0.4, 2.2);
    ratio = mix(ratio, vec3(1.0), clamp(sn0 * 1.5, 0.0, 1.0));             // where snow lies, the snow below stands for it
    float rl = dot(ratio, vec3(0.3, 0.55, 0.15));
    col *= pow(rl, 2.2) * (ratio / rl);                                    // brightness in light terms; the tint as it is
    vec4 st = texture2D(uState, q);
    float lum = dot(col, vec3(0.3, 0.55, 0.15));
    float veg = clamp((col.g - max(col.r, col.b) * 0.92) * 14.0, 0.0, 1.0);          // green plants
    float field = clamp((col.r - col.b) * 6.0, 0.0, 1.0) * (1.0 - smoothstep(0.18, 0.35, lum));   // tan, not desert-bright
    field *= smoothstep(0.62, 0.75, col.g / max(col.r, 0.001));   // farmland is greener than desert sand and rock (Dec 19, 2026: deserts were read as fields)
    // a dry season browns the plants, a wet one greens them (El Nino / La Nina in the simulation)
    float moist = (st.r * 255.0 - 128.0) / 255.0;
    if (moist < 0.0) col = mix(col, col * vec3(1.25, 0.9, 0.55), clamp(-moist * 1.6, 0.0, 0.7) * max(veg, field));
    else col = mix(col, col * vec3(0.8, 1.12, 0.8), clamp(moist * 1.2, 0.0, 0.45) * max(veg, field));
    // cities: built-up land around the real night lights, spreading as the economy grows
    float L = texture2D(uCity, q).r;
    float g = exp2((st.g * 255.0 - 128.0) / 20.0);
    // only where there are real lights now: the picture's faint background, scaled up, had turned whole fast-growing
    // countries grey (Dec 19, 2026); and a city spreads at most to where its lights are a quarter as bright
    // (the Black Marble picture shows bare land at about 0.13-0.16 even with no lights: only the light above that grows)
    float u0 = smoothstep(0.22, 0.55, L), u1 = max(u0, smoothstep(0.22, 0.55, 0.18 + max(0.0, L - 0.18) * sqrt(min(g, 16.0))));
    // sprawl: outward into the countryside around the cities, and the world's new cities (sprawl.js); never on water
    float water = smoothstep(0.0, 0.04, col.b - col.r) * (1.0 - smoothstep(0.06, 0.16, lum));
    u1 = max(u1, sprawlAt(q, g) * 0.8 * (1.0 - water));
    u1 = max(u1, builtAt(q) * smoothstep(0.6, 0.95, texture2D(uSprawl, q).g) * (1.0 - water));
    float du = u1 - u0;
    // built-up land seen from above: mottled grey-brown (roofs, roads, a few trees), not a flat grey
    vec3 town = mix(vec3(0.24, 0.23, 0.22), vec3(0.40, 0.37, 0.33), sprawlNoise(q * vec2(14000.0, 7000.0)));
    if (du > 0.0) col = mix(col, town, du * 0.6);
    else col = mix(col, col * vec3(0.85, 1.05, 0.8), -du * 0.5);
    // fields back to forest after lab-grown food (a game rule), over about fifty years
    float regrow = st.b * (1.0 - u1);
    col = mix(col, vec3(0.025, 0.06, 0.025), regrow * 0.6 * max(field, veg * 0.4));
    col = mix(col, vec3(0.78, 0.81, 0.86), sn * 0.92);
    diffuseColor.rgb = col;
  }
  #endif`);
  };
  m.customProgramCacheKey = () => prevKey() + "|land";
  m.needsUpdate = true;
  return {
    material: m,
    setWorld(g) {
      if (!g) return;
      paint(g.nations);
      setSprawlProjects(g.projects);
      const d = String(g.date || "");
      const mi = MONTHS.indexOf(d.split(" ")[0].toLowerCase()), yr = parseInt(d.split(" ").pop(), 10);
      if (mi >= 0) setMonth(mi);
      if (yr) U.uWarm.value = Math.max(0, warmingAt(yr) - warmingAt(2010));
    },
  };
}
