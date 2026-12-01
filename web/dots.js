// Round, raised dots: every dot (people, cars) is drawn as a small lit ball, with a soft highlight up and to the left
// and darker edges, instead of a flat glow, at every distance. Works on any PointsMaterial, alongside whatever else
// its shader already does (fading at the globe's edge, the day clock...).
export function roundDots(m) {
  if (!m || m.userData.round) return m;
  m.userData.round = true;
  m.map = null;                                              // the disc is drawn here, not from a soft texture
  const prev = m.onBeforeCompile, key = m.customProgramCacheKey;
  m.onBeforeCompile = (sh, r) => {
    if (prev) prev.call(m, sh, r);
    sh.fragmentShader = sh.fragmentShader.replace("#include <map_particle_fragment>", `#include <map_particle_fragment>
  {
    vec2 c = gl_PointCoord * 2.0 - 1.0; float r2 = dot(c, c);
    if (r2 > 1.0) discard;
    vec3 n = vec3(c.x, -c.y, sqrt(1.0 - r2)), L = normalize(vec3(-0.45, 0.55, 0.7));
    float lit = 0.45 + 0.65 * max(dot(n, L), 0.0);
    float hi = pow(max(dot(reflect(-L, n), vec3(0.0, 0.0, 1.0)), 0.0), 18.0) * 0.4;
    diffuseColor.rgb = diffuseColor.rgb * lit + hi;
    diffuseColor.a *= smoothstep(1.0, 0.75, r2);
  }`);
  };
  const base = key && key !== m.constructor.prototype.customProgramCacheKey ? key.bind(m) : null;
  m.customProgramCacheKey = () => (base ? base() : "") + "|round";
  m.needsUpdate = true;
  return m;
}
