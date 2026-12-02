// Day and night: where the sun is right now (real time, like the streets' day close up), and a soft sunrise/sunset
// line that darkens the ground, the relief and the clouds on the night side. The people dots, borders and traffic
// stay as bright as ever, so nothing the simulation shows is hidden at night; the night lights (lights.js) show only
// where it's dark.
import * as THREE from "/vendor/three.min.js";

const D = Math.PI / 180;
export const SUN = { uSun: { value: new THREE.Vector3(1, 0, 0) } };
export const NIGHT_DIM = 0.42;                // how dark the night side gets (1 = as bright as day)

// the point on Earth with the sun straight overhead (NOAA's low-precision formulas: good to a fraction of a degree)
export function subsolar(t = new Date()) {
  const jd = t.getTime() / 86400000 + 2440587.5, n = jd - 2451545.0;
  const L = (280.46 + 0.9856474 * n) % 360, g = ((357.528 + 0.9856003 * n) % 360) * D;
  const lam = (L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D, eps = (23.439 - 0.0000004 * n) * D;
  const dec = Math.asin(Math.sin(eps) * Math.sin(lam));
  const ra = Math.atan2(Math.cos(eps) * Math.sin(lam), Math.cos(lam));
  const gmst = (280.46061837 + 360.98564736629 * n) % 360;          // the sky's turn over Greenwich, degrees
  let lon = (ra / D - gmst) % 360; if (lon > 180) lon -= 360; if (lon < -180) lon += 360;
  return { lon, lat: dec / D };
}

export function updateSun(t = new Date()) {
  const { lon, lat } = subsolar(t);
  const phi = (lon + 180) * D, a = lat * D, c = Math.cos(a);              // the globe's own lon/lat → xyz
  SUN.uSun.value.set(-Math.cos(phi) * c, Math.sin(a), Math.sin(phi) * c);
}
updateSun();

// shared bits of shader: night = 0 in daylight, 1 once the sun is well below the horizon (a twilight band between)
export const NIGHT_GLSL = `uniform vec3 uSun; varying vec3 vSunP;
float sunNight(vec3 p) { return smoothstep(0.06, -0.14, dot(normalize(p), uSun)); }
`;

// darken a material's ground on the night side (keeps any shader changes the material already has)
export function addNight(m, dim = NIGHT_DIM) {
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey && m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : null;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.uniforms.uSun = SUN.uSun;
    sh.vertexShader = "varying vec3 vSunP;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vSunP = position;");
    sh.fragmentShader = NIGHT_GLSL + sh.fragmentShader.replace("#include <dithering_fragment>",
      `gl_FragColor.rgb *= mix(1.0, ${dim.toFixed(3)}, sunNight(vSunP));\n#include <dithering_fragment>`);
  };
  m.customProgramCacheKey = () => (prevKey ? prevKey() : "") + "|night";
  m.needsUpdate = true;
  return m;
}
