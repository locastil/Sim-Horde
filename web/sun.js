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

// Sunlight on the ground, as it is right now: brighter where the sun is high, golden near sunrise and sunset, and
// (from space, with the elevation picture) mountains lit from wherever the sun really is: slopes facing it bright,
// the far side in shadow, long shadows when it's low, nearly flat at noon. The night side is addNight's.
let ELEV = null;
function elevTexture() {
  if (!ELEV) {
    ELEV = new THREE.TextureLoader().load("/geo/relief_elev.webp");
    ELEV.colorSpace = THREE.NoColorSpace; ELEV.minFilter = ELEV.magFilter = THREE.LinearFilter; ELEV.generateMipmaps = false;
  }
  return ELEV;
}
export const SUN_LOCAL_GLSL = `
vec3 sunLocal(vec3 p) {                      // the sun's direction at a point: (east, north, up)
  vec3 up = normalize(p), north = normalize(vec3(0.0, 1.0, 0.0) - up * up.y + vec3(1e-5, 0.0, 0.0)), east = cross(north, up);
  return vec3(dot(uSun, east), dot(uSun, north), dot(uSun, up));
}
`;
export function addSunlight(m, relief = false) {
  const prev = m.onBeforeCompile;
  const prevKey = m.customProgramCacheKey && m.customProgramCacheKey !== THREE.Material.prototype.customProgramCacheKey ? m.customProgramCacheKey.bind(m) : null;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev(sh, r);
    sh.uniforms.uSun = SUN.uSun;
    if (relief) sh.uniforms.uElev = { value: elevTexture() };
    if (!/varying vec3 vSunP;/.test(sh.vertexShader))
      sh.vertexShader = "varying vec3 vSunP;\n" + sh.vertexShader.replace("#include <begin_vertex>", "#include <begin_vertex>\n  vSunP = position;");
    if (!/uniform vec3 uSun;/.test(sh.fragmentShader)) sh.fragmentShader = NIGHT_GLSL + sh.fragmentShader;
    // the helpers go just after the sun's own declarations (which sit at the very top)
    sh.fragmentShader = sh.fragmentShader.replace(NIGHT_GLSL, NIGHT_GLSL + (relief ? "uniform sampler2D uElev;\n" : "") + SUN_LOCAL_GLSL);
    sh.fragmentShader = sh.fragmentShader.replace("#include <map_fragment>", `#include <map_fragment>
  {
    vec3 Ls = sunLocal(vSunP); float d = Ls.z;
    float day = smoothstep(-0.03, 0.1, d);                                // the sun is up
    float lit = 0.66 + 0.34 * clamp(d * 1.8, 0.0, 1.0);                   // brighter where it's high in the sky
    float shade = 1.0;
    ${relief ? `#ifdef USE_MAP
    vec2 q = vMapUv, px = 1.0 / vec2(textureSize(uElev, 0));
    float e0 = texture2D(uElev, q).r;
    if (e0 > 0.5) {                                                        // land: light the slopes from the real sun
      float ex = texture2D(uElev, q + vec2(px.x, 0.0)).r - texture2D(uElev, q - vec2(px.x, 0.0)).r;
      float ny = texture2D(uElev, q + vec2(0.0, px.y)).r - texture2D(uElev, q - vec2(0.0, px.y)).r;
      float c = max(0.25, cos((q.y - 0.5) * 3.14159265));                 // a texel is narrower toward the poles
      vec3 nrm = normalize(vec3(-ex * 14.0 / c, -ny * 14.0, 1.0));
      vec3 L = normalize(vec3(Ls.xy, max(d, 0.06)));
      shade = clamp(dot(nrm, L) / L.z, 0.35, 1.45);
    }
    #endif` : ""}
    float gold = smoothstep(0.24, 0.03, d) * smoothstep(-0.07, 0.01, d);   // sunrise and sunset: warm, low light
    diffuseColor.rgb *= mix(1.0, lit * shade, day) * mix(vec3(1.0), vec3(1.2, 0.9, 0.68), gold * 0.75);
  }`);
  };
  m.customProgramCacheKey = () => (prevKey ? prevKey() : "") + (relief ? "|sun-relief" : "|sun");
  m.needsUpdate = true;
  return m;
}
