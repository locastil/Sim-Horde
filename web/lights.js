// Light pollution: the real night lights seen from space (NASA's Black Marble, from the VIIRS instrument, via NASA
// GIBS), laid faintly over the globe in a warm street-light colour. It's measured light, not the simulation: where
// people light up the night, roads and all. Kept soft, and drawn under the people dots, so it never floods them;
// it fades away close in, where the picture would only be a blur.
// The simulated world's development on top (Dec 18, 2026): each country's lights are scaled by how much its whole
// economy has grown or shrunk since the start (the engine's "glow": nights brighten about 1.5% for each 1% of GDP,
// IMF and World Bank estimates from VIIRS). A booming country's faint suburbs and roads light up; a collapsed one goes dark.
import * as THREE from "/vendor/three.min.js";
import { SUN, NIGHT_GLSL } from "/sun.js";
import { sprawlTex, SPRAWL_GLSL } from "/sprawl.js";

const LAYER = "VIIRS_Black_Marble", TIME = "2016-01-01";
const URL = (w, h) => "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0"
  + `&LAYERS=${LAYER}&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/jpeg&TIME=${TIME}`;
const SIZE = { low: 0, medium: 4096, high: 8192, epic: 8192 };

// which country each point of the map is in: the country outlines drawn once into a 2048 x 1024 picture, each in its
// own colour (an index), kept as a country number per point
const GW = 2048, GH = 1024, NMAX = 1024;
let idP = null;
export function countryIds() {
  return idP || (idP = fetch("/geo/countries_low.json").then((r) => r.json()).then((d) => {
    const c = document.createElement("canvas"); c.width = GW; c.height = GH;
    const g = c.getContext("2d", { willReadFrequently: true });
    const nums = [];
    d.f.forEach(([num, rings], i) => {
      const k = i + 1; nums[k] = num;
      g.fillStyle = `rgb(${k >> 8},${k & 255},255)`; g.beginPath();
      for (const flat of rings) {
        let x = 0, y = 0;
        for (let j = 0; j < flat.length; j += 2) {
          x += flat[j]; y += flat[j + 1];
          const px = (x / d.q + 180) / 360 * GW, py = (90 - y / d.q) / 180 * GH;
          j ? g.lineTo(px, py) : g.moveTo(px, py);
        }
        g.closePath();
      }
      g.fill("evenodd");
    });
    const px = g.getImageData(0, 0, GW, GH).data, idx = new Uint16Array(GW * GH);
    for (let p = 0, i = 0; i < idx.length; i++, p += 4) idx[i] = px[p + 2] === 255 ? (px[p] << 8) | px[p + 1] : 0;   // edge blends: no country
    return { idx, nums };
  }).catch(() => null));
}

export function addLights(world, tier) {
  const W = SIZE[tier] || 0;
  if (!W) return { update() {}, dispose() {} };
  const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  // each country's glow painted into a picture of the planet (128 = as at the start, 20 steps to a doubling), read by
  // the shader at the same place as the lights picture
  const gc = document.createElement("canvas"); gc.width = GW; gc.height = GH;
  const gg = gc.getContext("2d"), gimg = gg.createImageData(GW, GH);
  const gainTex = new THREE.CanvasTexture(gc); gainTex.minFilter = gainTex.magFilter = THREE.LinearFilter; gainTex.generateMipmaps = false;
  const U = { uGain: { value: gainTex }, uUseIds: { value: 0 }, uSprawl: { value: sprawlTex } };
  let ids = null, pending = null;
  const applyGlow = (nations) => {
    if (!ids) { pending = nations; return; }
    const byte = new Uint8Array(NMAX).fill(128);
    ids.nums.forEach((num, k) => {
      const n = nations && nations[num];
      if (n && n.glow > 0) byte[k] = Math.max(0, Math.min(255, Math.round(128 + 20 * Math.log2(n.glow))));
    });
    const o = gimg.data, I = ids.idx;
    for (let i = 0, p = 0; i < I.length; i++, p += 4) { o[p] = byte[I[i]]; o[p + 3] = 255; }
    gg.putImageData(gimg, 0, 0); gainTex.needsUpdate = true; U.uUseIds.value = 1;
  };
  countryIds().then((r) => { if (!r) return; ids = r; if (pending) applyGlow(pending); });
  // only the lit places, in sodium-lamp orange-white; the faint background of the picture stays dark
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uSun = SUN.uSun; Object.assign(sh.uniforms, U);
    sh.vertexShader = "varying vec3 vSunP;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vSunP = position;");
    sh.fragmentShader = "uniform sampler2D uGain; uniform float uUseIds;\n" + NIGHT_GLSL + SPRAWL_GLSL + sh.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
  { float l = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
    if (uUseIds > 0.5) {                                  // this country's growth since the start (see glow above)
      float gv = texture2D(uGain, vMapUv).r * 255.0;
      l *= pow(exp2((gv - 128.0) / 20.0), 0.5);           // shown with the square root: brighter suburbs, not a white sheet
      l = max(l, sprawlAt(vMapUv, exp2((gv - 128.0) / 20.0)) * 0.42);   // the suburbs cities have spread into (sprawl.js)
    }
    l = max(l, builtAt(vMapUv) * 0.75);                  // new cities and floating ones out at sea
    l = pow(smoothstep(0.18, 1.0, l), 1.8);
    diffuseColor.rgb = vec3(1.0, 0.68, 0.34) * l * sunNight(vSunP); }`);   // lit only where it's dark
  };
  mat.customProgramCacheKey = () => "night-lights";
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.0009, 256, 128), mat);
  mesh.renderOrder = -1; mesh.visible = false; mesh.userData.glow = true;      // (like the old glow: under the dots, not lifted)
  world.add(mesh);
  let ready = false;
  let gone = false;
  const load = (tries) => new THREE.TextureLoader().setCrossOrigin("anonymous").load(URL(W, W / 2), (t) => {
    if (gone) { t.dispose(); return; }
    t.anisotropy = 4;                                         // (raw brightness, as the picture was made) t.minFilter = THREE.LinearMipmapLinearFilter;
    mat.map = t; mat.needsUpdate = true; ready = true;
  }, undefined, () => { if (!gone && tries < 3) setTimeout(() => load(tries + 1), 5000 * (tries + 1)); });   // a lost request: try again
  load(0);
  return {
    // full strength from space, fading out between about 300 and 60 km up
    setGlow(nations) { applyGlow(nations); },
    update(alt) {
      const k = ready ? 0.4 * Math.max(0, Math.min(1, (alt - 0.03) / 0.12)) : 0;
      mat.opacity = k; mesh.visible = k > 0.005;
    },
    dispose() { gone = true; world.remove(mesh); mesh.geometry.dispose(); if (mat.map) mat.map.dispose(); gainTex.dispose(); mat.dispose(); },
  };
}
