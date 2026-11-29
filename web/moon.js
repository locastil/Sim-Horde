// The moon, for the globe (being tried out: only with ?moon=1 in the address).
// It orbits the planet in its real direction over the simulation's calendar, turning with the globe when you spin it,
// passing behind the planet and in front of it, once round each simulated month (gliding through the month in the
// time the month takes to run). It's lit from the real direction of the sun, so its phase is right from any view. Its surface is drawn here (plains and craters), so there's no picture to license.
import * as THREE from "/vendor/three.min.js";

const D = Math.PI / 180;
const DIST = 2.2, SIZE = 0.273;                   // in Earth radii: the true size (27% of Earth), but about 27 times closer than real (60) so it stays in view
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function vec(lon, lat, r) {                       // same mapping as the globe's texture
  const phi = (lon + 180) * D, la = lat * D;
  return new THREE.Vector3(-Math.cos(phi) * Math.cos(la) * r, Math.sin(la) * r, Math.sin(phi) * Math.cos(la) * r);
}

// where the sun and the moon are straight overhead, at a moment given as days since 1 January 2000, 12:00 UTC
// (low-precision formulas from the Astronomical Almanac: within a degree or so for the sun, a few for the moon)
function overhead(d) {
  const eps = (23.439 - 0.0000004 * d) * D;
  const sub = (lam, beta) => {
    const x = Math.cos(beta) * Math.cos(lam), y = Math.cos(beta) * Math.sin(lam), z = Math.sin(beta);
    const ye = y * Math.cos(eps) - z * Math.sin(eps), ze = y * Math.sin(eps) + z * Math.cos(eps);
    const ra = Math.atan2(ye, x) / D, dec = Math.asin(ze) / D;
    const gmst = 280.46061837 + 0.98564736629 * d;  // always noon UTC: the globe has no time of day, so the moon laps the planet once a month, not daily
    return [((((ra - gmst) % 360) + 540) % 360) - 180, dec];
  };
  const g = (357.528 + 0.9856003 * d) * D, L = 280.46 + 0.9856474 * d;
  const ls = L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g);
  const sun = sub(ls * D, 0);
  const Lm = 218.316 + 13.176396 * d, Mm = (134.963 + 13.064993 * d) * D, F = (93.272 + 13.22935 * d) * D;
  const lm = Lm + 6.289 * Math.sin(Mm);
  const moon = sub(lm * D, 5.128 * Math.sin(F) * D);
  const ahead = ((((lm - ls) % 360) + 360) % 360);   // how far the moon is ahead of the sun: 0 new, 180 full
  return { sun, moon, ahead };
}

function surface() {                              // grey highlands, darker "seas", and craters
  const W = 2048, H = 1024, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d");
  let s = 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  x.fillStyle = "#e4e3df"; x.fillRect(0, 0, W, H);
  for (let i = 0; i < 5000; i++) {                // grain
    const v = 200 + Math.floor(rnd() * 45); x.fillStyle = `rgba(${v},${v},${v - 3},0.16)`;
    x.beginPath(); x.arc(rnd() * W, rnd() * H, 2 + rnd() * 14, 0, 6.283); x.fill();
  }
  for (let i = 0; i < 9; i++) {                   // seas: broad dark patches
    const cx = rnd() * W, cy = H * (0.25 + rnd() * 0.5), r = 100 + rnd() * 220;
    const gr = x.createRadialGradient(cx, cy, r * 0.35, cx, cy, r);
    gr.addColorStop(0, "rgba(120,121,124,0.5)"); gr.addColorStop(1, "rgba(120,121,124,0)");
    x.fillStyle = gr; x.beginPath(); x.ellipse(cx, cy, r * 1.3, r, rnd() * 3, 0, 6.283); x.fill();
  }
  for (let i = 0; i < 700; i++) {                 // craters: a shadowed floor, a dark inner edge, a bright sunlit rim
    const cx = rnd() * W, cy = H * (0.06 + rnd() * 0.88), r = Math.pow(rnd(), 2.5) * 52 + 2.5;
    x.fillStyle = "rgba(150,150,152,0.45)"; x.beginPath(); x.arc(cx, cy, r, 0, 6.283); x.fill();
    x.strokeStyle = "rgba(95,95,98,0.55)"; x.lineWidth = Math.max(1, r * 0.16);
    x.beginPath(); x.arc(cx + r * 0.08, cy + r * 0.08, r * 0.9, 0.4, 2.7); x.stroke();
    x.strokeStyle = "rgba(255,255,252,0.85)"; x.lineWidth = Math.max(1, r * 0.14);
    x.beginPath(); x.arc(cx, cy, r, 3.5, 6.0); x.stroke();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function addMoon(scene, world, camera) {
  const sunDir = new THREE.Vector3(1, 0, 0);         // where the sunlight comes from, turned with the globe
  // the globe draws with a logarithmic depth buffer, so the moon has to write its depth the same way,
  // or the planet always wins and the moon can never pass in front of it
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: surface() }, sun: { value: sunDir } },
    vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv; varying vec3 vN; varying vec3 vV; void main(){ vUv = uv; vN = normalize(normal); vV = normalize(normalMatrix * normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
    // shaded like a ball: light falls off toward the shadow line, craters get relief from the surface's own light and dark
    // (catching light on one side, shadow on the other), and the edge darkens a little as you look across it
    fragmentShader: "#include <logdepthbuf_pars_fragment>\nuniform sampler2D map; uniform vec3 sun; varying vec2 vUv; varying vec3 vN; varying vec3 vV; float lum(vec2 u){ vec3 c = texture2D(map, u).rgb; return dot(c, vec3(0.333)); } void main(){\n#include <logdepthbuf_fragment>\nvec3 n = normalize(vN); vec3 t = normalize(cross(vec3(0.0, 1.0, 0.0), n) + vec3(1e-4)); vec3 b = cross(n, t); float h = lum(vUv); float hx = lum(vUv + vec2(1.0 / 2048.0, 0.0)) - h; float hy = lum(vUv + vec2(0.0, 1.0 / 1024.0)) - h; vec3 nb = normalize(n - (t * hx + b * hy) * 7.0); float d = max(dot(nb, sun), 0.0) * smoothstep(-0.03, 0.18, dot(n, sun)); float limb = 0.72 + 0.28 * clamp(normalize(vV).z, 0.0, 1.0); vec3 c = texture2D(map, vUv).rgb; gl_FragColor = vec4(c * (0.02 + 1.18 * pow(d, 0.85)) * limb, 1.0); }",
  });
  const moon = new THREE.Mesh(new THREE.SphereGeometry(SIZE, 64, 32), mat);
  moon.visible = false;
  scene.add(moon);
  let base = null, secs = 300, t0 = 0;
  const dir = new THREE.Vector3(), q = new THREE.Quaternion();
  return {
    setWorld(g) {                                 // a new simulated month has begun
      const m = /^([A-Za-z]+)\s+(\d{4})$/.exec((g && g.date) || "");
      if (!m || MONTHS.indexOf(m[1].toLowerCase()) < 0) { moon.visible = false; return; }
      base = (Date.UTC(+m[2], MONTHS.indexOf(m[1].toLowerCase()), 1, 12) - Date.UTC(2000, 0, 1, 12)) / 864e5;
      secs = Math.max(30, Number(g.month_secs) || 300); t0 = performance.now();
      moon.visible = true; this.tick(t0);
    },
    tick(now) {                                   // glide through the month: one simulated day per secs/30 seconds
      if (base == null) return;
      const day = Math.min(30, ((now - t0) / 1000 / secs) * 30);
      const p = overhead(base + day);
      // the real moon's direction, turned with the globe
      world.getWorldQuaternion(q);
      dir.copy(vec(p.moon[0], p.moon[1], 1)).applyQuaternion(q).normalize();
      moon.position.copy(dir).multiplyScalar(DIST);     // a real orbit: it passes behind the planet and in front of it
      // seen from here the moon is far closer than the real one, so on the near side perspective would blow it up;
      // keep it looking its true size next to the planet, about a quarter of Earth's width, wherever it is in its orbit
      moon.scale.setScalar(moon.position.distanceTo(camera.position) / Math.max(camera.position.length(), 1e-3));
      sunDir.copy(vec(p.sun[0], p.sun[1], 1)).applyQuaternion(q).normalize();   // lit by the real sun, turned with the globe
    },
  };
}
