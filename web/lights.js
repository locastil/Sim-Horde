// Light pollution: the real night lights seen from space (NASA's Black Marble, from the VIIRS instrument, via NASA
// GIBS), laid faintly over the globe in a warm street-light colour. It's measured light, not the simulation: where
// people light up the night, roads and all. Kept soft, and drawn under the people dots, so it never floods them;
// it fades away close in, where the picture would only be a blur.
import * as THREE from "/vendor/three.min.js";
import { SUN, NIGHT_GLSL } from "/sun.js";

const LAYER = "VIIRS_Black_Marble", TIME = "2016-01-01";
const URL = (w, h) => "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0"
  + `&LAYERS=${LAYER}&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${w}&HEIGHT=${h}&FORMAT=image/jpeg&TIME=${TIME}`;
const SIZE = { low: 0, medium: 4096, high: 8192, epic: 8192 };

export function addLights(world, tier) {
  const W = SIZE[tier] || 0;
  if (!W) return { update() {}, dispose() {} };
  const mat = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  // only the lit places, in sodium-lamp orange-white; the faint background of the picture stays dark
  mat.onBeforeCompile = (sh) => {
    sh.uniforms.uSun = SUN.uSun;
    sh.vertexShader = "varying vec3 vSunP;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vSunP = position;");
    sh.fragmentShader = NIGHT_GLSL + sh.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
  { float l = max(diffuseColor.r, max(diffuseColor.g, diffuseColor.b));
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
    update(alt) {
      const k = ready ? 0.4 * Math.max(0, Math.min(1, (alt - 0.03) / 0.12)) : 0;
      mat.opacity = k; mesh.visible = k > 0.005;
    },
    dispose() { world.remove(mesh); mesh.geometry.dispose(); if (mat.map) mat.map.dispose(); mat.dispose(); },
  };
}
