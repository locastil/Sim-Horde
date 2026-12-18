// Light pollution: the real night lights seen from space (NASA's Black Marble, from the VIIRS instrument, via NASA
// GIBS), laid faintly over the globe in a warm street-light colour. It's measured light, not the simulation: where
// people light up the night, roads and all. Kept soft, and drawn under the people dots, so it never floods them;
// it fades away close in, where the picture would only be a blur.
// The simulated world's development on top (Dec 18, 2026): each country's lights are scaled by how much its whole
// economy has grown or shrunk since the start (the engine's "glow": nights brighten about 1.5% for each 1% of GDP,
// IMF and World Bank estimates from VIIRS). A booming country's faint suburbs and roads light up; a collapsed one goes dark.
import * as THREE from "/vendor/three.min.js";
import { SUN, NIGHT_GLSL } from "/sun.js";

const LAYER = "VIIRS_Black_Marble", TIME = "2016-01-01";
const URL = (w, h) => "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0"
  + `&LAYERS=${LAYER}&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/jpeg&TIME=${TIME}`;
const SIZE = { low: 0, medium: 4096, high: 8192, epic: 8192 };

// which country each point of the map is in: the country outlines drawn once into a 2048 x 1024 picture, each in its
// own colour (an index), read by the shader to look up that country's glow
const GW = 2048, GH = 1024, NMAX = 1024;
let idP = null;
function countryIds() {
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
    const px = g.getImageData(0, 0, GW, GH);
    for (let p = 0; p < px.data.length; p += 4) if (px.data[p + 2] !== 255) { px.data[p] = px.data[p + 1] = 0; }   // edge blends: no country
    const rows = new Uint8Array(GW * GH * 4);                    // bottom row first, as the texture is read (south at v = 0)
    for (let y = 0; y < GH; y++) rows.set(px.data.subarray((GH - 1 - y) * GW * 4, (GH - y) * GW * 4), y * GW * 4);
    const t = new THREE.DataTexture(rows, GW, GH, THREE.RGBAFormat);
    t.magFilter = t.minFilter = THREE.NearestFilter; t.needsUpdate = true;
    return { tex: t, nums };
  }).catch(() => null));
}

export function addLights(world, tier) {
  const W = SIZE[tier] || 0;
  if (!W) return { update() {}, dispose() {} };
  const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  // each country's glow, as log2 steps in one byte (128 = as at the start, 20 steps to a doubling)
  const gainData = new Uint8Array(NMAX * 4).fill(128);
  const gainTex = new THREE.DataTexture(gainData, NMAX, 1, THREE.RGBAFormat);
  gainTex.magFilter = gainTex.minFilter = THREE.NearestFilter; gainTex.needsUpdate = true;
  const U = { uIds: { value: null }, uGain: { value: gainTex }, uUseIds: { value: 0 } };
  let ids = null, pending = null;
  const applyGlow = (nations) => {
    if (!ids) { pending = nations; return; }
    gainData.fill(128);
    ids.nums.forEach((num, k) => {
      const n = nations && nations[num];
      if (n && n.glow > 0) gainData[k * 4] = Math.max(0, Math.min(255, Math.round(128 + 20 * Math.log2(n.glow))));
    });
    gainTex.needsUpdate = true;
  };
  countryIds().then((r) => { if (!r) return; ids = r; U.uIds.value = r.tex; U.uUseIds.value = 1; if (pending) applyGlow(pending); });
  // only the lit places, in sodium-lamp orange-white; the faint background of the picture stays dark
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uSun = SUN.uSun; Object.assign(sh.uniforms, U);
    sh.vertexShader = "varying vec3 vSunP;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vSunP = position;");
    sh.fragmentShader = "uniform sampler2D uIds; uniform sampler2D uGain; uniform float uUseIds;\n" + NIGHT_GLSL + sh.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
  { float l = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
    if (uUseIds > 0.5) {                                  // this country's growth since the start (see glow above)
      vec3 id = texture2D(uIds, vMapUv).rgb;
      float k = floor(id.r * 255.0 + 0.5) * 256.0 + floor(id.g * 255.0 + 0.5);
      float gv = texture2D(uGain, vec2((k + 0.5) / ${NMAX}.0, 0.5)).r * 255.0;
      l *= pow(exp2((gv - 128.0) / 20.0), 0.5);           // shown with the square root: brighter suburbs, not a white sheet
    }
    l = pow(smoothstep(0.18, 1.0, l), 1.8);
    diffuseColor.rgb = vec3(1.0, 0.68, 0.34) * l * sunNight(vSunP); }`);   // lit only where it's dark
  };
  mat.customProgramCacheKey = () => "night-lights";
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1.0009, 256, 128), mat);
  mesh.renderOrder = -1; mesh.visible = false; mesh.userData.glow = true;      // (like the old glow: under the dots, not lifted)
  world.add(mesh);
  let ready = false;
  new THREE.TextureLoader().setCrossOrigin("anonymous").load(URL(W, W / 2), (t) => {
    t.anisotropy = 4;                                         // (raw brightness, as the picture was made) t.minFilter = THREE.LinearMipmapLinearFilter;
    mat.map = t; mat.needsUpdate = true; ready = true;
  }, undefined, () => {});
  return {
    // full strength from space, fading out between about 300 and 60 km up
    setGlow(nations) { applyGlow(nations); },
    update(alt) {
      const k = ready ? 0.4 * Math.max(0, Math.min(1, (alt - 0.03) / 0.12)) : 0;
      mat.opacity = k; mesh.visible = k > 0.005;
    },
    dispose() { world.remove(mesh); mesh.geometry.dispose(); if (mat.map) mat.map.dispose(); gainTex.dispose(); mat.dispose(); },
  };
}
