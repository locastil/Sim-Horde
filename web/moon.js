// The moon, for the globe (hide it with ?nomoon in the address).
// It orbits the planet in its real direction over the simulation's calendar, turning with the globe when you spin it,
// passing behind the planet and in front of it, once round each simulated month (gliding through the month in the
// time the month takes to run). It's lit from the real direction of the sun, so its phase is right from any view. Its surface is drawn here: the real seas roughly where they are, the near side always facing the Earth as the real one does, and soft craters, so there's no picture to license.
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

// the moon's real seas (selenographic latitude, longitude east, radius in degrees, stretch east-west): the dark
// plains you can see from Earth, roughly where they are, so it reads as our moon rather than a grey ball
const SEAS = [[20, -50, 30, 1.4], [33, -16, 17, 1.1], [28, 17, 10, 1], [8, 31, 12, 1.1], [17, 59, 7, 1.2],
  [-8, 51, 9, 0.9], [-15, 35, 6, 1], [-21, -17, 10, 1.2], [-24, -39, 6, 1], [56, 0, 8, 3.2], [-10, -23, 6, 1],
  [13, 4, 5, 1], [7, -30, 8, 1.3], [0, -60, 10, 0.8], [-19, -90, 5, 1], [27, 147, 4, 1]];
// young craters whose bright rays splash across the near side
const RAYED = [[-43, -11, 2.4, 1], [10, -20, 2.6, 0.8], [8, -38, 1.5, 0.6], [-9, 4, 1.4, 0.5]];

function surface() {
  const W = 2048, H = 1024, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d");
  let s = 11; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  // smooth noise that wraps east-west, layered at several sizes, for the soft mottling of the real surface
  const G = 64, grid = Float32Array.from({ length: G * G }, rnd);
  const noise = (u, v, f) => {
    const X = u * f, Y = v * f, xi = Math.floor(X), yi = Math.floor(Y), fx = X - xi, fy = Y - yi;
    const at = (a, b) => grid[(((b % G) + G) % G) * G + (((a % f) + f) % f) % G];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const top = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx, bot = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
    return top + (bot - top) * sy;
  };
  const fbm = (u, v, base) => { let t = 0, a = 0.5, f = base; for (let k = 0; k < 5; k++) { t += a * noise(u, v, f); a *= 0.5; f *= 2; } return t; };
  const seas = SEAS.map(([la, lo, r, st]) => [la * D, lo * D, r * D, st]);
  // the plains and seas at half size (quick to work out), then stretched smooth onto the full surface
  const w = W / 2, h = H / 2, small = document.createElement("canvas"); small.width = w; small.height = h;
  const sea = new Float32Array(w * h), img = small.getContext("2d").createImageData(w, h), px = img.data;
  for (let j = 0; j < h; j++) {
    const lat = (0.5 - (j + 0.5) / h) * Math.PI, cl = Math.cos(lat), v = j / h;
    for (let i = 0; i < w; i++) {
      const u = i / w, lon = (u - 0.25) * 2 * Math.PI;           // the near side's middle faces the Earth (see tick)
      const hi = fbm(u, v, 8), lo = fbm(u + 0.37, v + 0.21, 6), sh = fbm(u + 0.61, v + 0.47, 16);
      let m = 0;
      for (const [sla, slo, r, st] of seas) {                     // how far into a sea, with ragged shores
        let dl = lon - slo; dl -= 2 * Math.PI * Math.round(dl / (2 * Math.PI));
        const d = Math.hypot(dl * cl / st, lat - sla) / r + (lo - 0.5) * 1.3 + (sh - 0.5) * 0.9;
        if (d < 1.2) m = Math.max(m, Math.min(1, (1.2 - d) / 0.6));
      }
      sea[j * w + i] = m;
      const high = 0.72 + 0.18 * (hi - 0.5), low = 0.44 + 0.16 * (sh - 0.5) + 0.08 * (hi - 0.5);
      const a = high + (low - high) * m * m * (3 - 2 * m);
      const k = (j * w + i) * 4, g = 255 * a;
      px[k] = g; px[k + 1] = g * 0.995; px[k + 2] = g * (0.98 + 0.02 * m); px[k + 3] = 255;
    }
  }
  small.getContext("2d").putImageData(img, 0, 0);
  x.imageSmoothingQuality = "high"; x.drawImage(small, 0, 0, W, H);
  // craters: very many small ones, few large (as on the real moon), soft-edged rather than outlined; a crater is
  // a slightly darker floor ringed by a slightly brighter rim, and the shading turns that into relief.
  // The seas are younger lava, so far fewer craters show on them.
  const crater = (cx, cy, r, k) => {
    const lat = (0.5 - cy / H) * Math.PI, sx = 1 / Math.max(0.15, Math.cos(lat));
    x.save(); x.translate(cx, cy); x.scale(sx, 1);
    const gr = x.createRadialGradient(0, 0, 0, 0, 0, r);
    gr.addColorStop(0, `rgba(60,60,62,${0.09 * k})`); gr.addColorStop(0.55, `rgba(60,60,62,${0.06 * k})`);
    gr.addColorStop(0.8, `rgba(255,255,250,${0.07 * k})`); gr.addColorStop(1, "rgba(255,255,250,0)");
    x.fillStyle = gr; x.beginPath(); x.arc(0, 0, r, 0, 6.283); x.fill(); x.restore();
  };
  for (let n = 0; n < 4200; n++) {
    const cx = rnd() * W, cy = H * (0.03 + rnd() * 0.94);
    const r = Math.min(26, 1.2 * Math.pow(1 - rnd(), -1 / 1.6));
    const m = sea[Math.floor(cy / 2) * w + Math.floor(cx / 2)];
    if (m > 0.5 && rnd() < 0.85) continue;
    crater(cx, cy, r, (0.55 + 0.45 * rnd()) * (1 - 0.6 * m));
  }
  for (const [la, lo, r, k] of RAYED) {             // bright young craters and their rays
    const cx = ((lo / 360 + 0.25 + 1) % 1) * W, cy = (0.5 - la / 180) * H, sx = 1 / Math.cos(la * D), R = r / 360 * W;
    x.save(); x.translate(cx, cy); x.scale(sx, 1);
    for (let q = 0; q < 14; q++) {
      const ang = rnd() * 6.283, len = R * (6 + rnd() * 16 * k), w = R * (0.8 + rnd() * 1.4);
      const gr = x.createLinearGradient(0, 0, Math.cos(ang) * len, Math.sin(ang) * len);
      gr.addColorStop(0, `rgba(255,255,250,${0.07 * k})`); gr.addColorStop(1, "rgba(255,255,250,0)");
      x.lineCap = "round"; x.strokeStyle = gr; x.lineWidth = w; x.beginPath(); x.moveTo(0, 0); x.lineTo(Math.cos(ang) * len, Math.sin(ang) * len); x.stroke();
    }
    const halo = x.createRadialGradient(0, 0, 0, 0, 0, R * 2.2);
    halo.addColorStop(0, `rgba(255,255,250,${0.3 * k})`); halo.addColorStop(1, "rgba(255,255,250,0)");
    x.fillStyle = halo; x.beginPath(); x.arc(0, 0, R * 2.2, 0, 6.283); x.fill(); x.restore();
    crater(cx, cy, R * 0.6, 1.2);
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  return t;
}

export function addMoon(scene, world, camera) {
  const sunDir = new THREE.Vector3(1, 0, 0);         // where the sunlight comes from, turned with the globe
  // the globe draws with a logarithmic depth buffer, so the moon has to write its depth the same way,
  // or the planet always wins and the moon can never pass in front of it
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: surface() }, sun: { value: sunDir }, real: { value: 0 } },
    vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv; varying vec3 vN; varying vec3 vV; uniform float real; void main(){ vUv = uv + vec2(real * 0.25, 0.0); vN = normalize(mat3(modelMatrix) * normal); vV = normalize(normalMatrix * normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
    // shaded like a ball: light falls off toward the shadow line, craters get relief from the surface's own light and dark
    // (catching light on one side, shadow on the other), and the edge darkens a little as you look across it
    fragmentShader: "#include <logdepthbuf_pars_fragment>\nuniform sampler2D map; uniform vec3 sun; varying vec2 vUv; varying vec3 vN; varying vec3 vV; float lum(vec2 u){ vec3 c = texture2D(map, u).rgb; return dot(c, vec3(0.333)); } void main(){\n#include <logdepthbuf_fragment>\nvec3 n = normalize(vN); vec3 t = normalize(cross(vec3(0.0, 1.0, 0.0), n) + vec3(1e-4)); vec3 b = cross(n, t); float h = lum(vUv); float hx = lum(vUv + vec2(1.0 / 2048.0, 0.0)) - h; float hy = lum(vUv + vec2(0.0, 1.0 / 1024.0)) - h; vec3 nb = normalize(n - (t * hx + b * hy) * 4.0); float d = max(dot(nb, sun), 0.0) * smoothstep(-0.03, 0.18, dot(n, sun)); float limb = 0.72 + 0.28 * clamp(normalize(vV).z, 0.0, 1.0); vec3 c = texture2D(map, vUv).rgb; float L = dot(c, vec3(0.299, 0.587, 0.114)); c = min(vec3(1.0), mix(vec3(L), c, 0.25) * 1.15); gl_FragColor = vec4(c * (0.06 + 1.14 * pow(d, 0.85)) * limb, 1.0); }",
  });
  // NASA's real colour map of the moon (Lunar Reconnaissance Orbiter, LROC; credit: NASA's Scientific Visualization
  // Studio), when it's on the site; the drawn surface stands in until it loads, or if it's missing. The map is centred
  // on 0° longitude; this sphere faces the Earth at a quarter of the way round, so it's shifted to match.
  new THREE.TextureLoader().load("/moon_lroc.jpg", (t) => {
    t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.offset.x = 0.25; t.anisotropy = 4;
    mat.uniforms.map.value.dispose(); mat.uniforms.map.value = t; mat.uniforms.real.value = 1;
  }, undefined, () => {});
  const moon = new THREE.Mesh(new THREE.SphereGeometry(SIZE, 64, 32), mat);
  moon.visible = false;
  scene.add(moon);
  let base = null, secs = 300, t0 = 0, fixedDay = null, last = null;
  const dir = new THREE.Vector3(), q = new THREE.Quaternion();
  return {
    setWorld(g) {                                 // a new simulated month has begun
      const m = /^([A-Za-z]+)\s+(\d{4})$/.exec((g && g.date) || "");
      if (!m || MONTHS.indexOf(m[1].toLowerCase()) < 0) { moon.visible = false; return; }
      base = (Date.UTC(+m[2], MONTHS.indexOf(m[1].toLowerCase()), 1, 12) - Date.UTC(2000, 0, 1, 12)) / 864e5;
      secs = Math.max(30, Number(g.month_secs) || 300); t0 = performance.now();
      moon.visible = true; this.tick(t0);
    },
    // for filming: where the moon and sun are overhead now, and holding the moon on one day of the month
    info() { return last && { moon: last.moon, sun: last.sun, ahead: last.ahead }; },
    hold(day) { fixedDay = day == null ? null : Math.max(0, Math.min(30, day)); },
    tick(now) {                                   // glide through the month: one simulated day per secs/30 seconds
      if (base == null) return;
      const day = fixedDay != null ? fixedDay : Math.min(30, ((now - t0) / 1000 / secs) * 30);
      const p = overhead(base + day); last = p;
      // the real moon's direction, turned with the globe
      world.getWorldQuaternion(q);
      dir.copy(vec(p.moon[0], p.moon[1], 1)).applyQuaternion(q).normalize();
      moon.position.copy(dir).multiplyScalar(DIST);     // a real orbit: it passes behind the planet and in front of it
      // seen from here the moon is far closer than the real one, so on the near side perspective would blow it up;
      // keep it looking its true size next to the planet, about a quarter of Earth's width, wherever it is in its orbit
      moon.up.copy(vec(0, 90, 1)).applyQuaternion(q);   // its north follows the planet's
      moon.lookAt(0, 0, 0);                              // the same face always toward the Earth, as the real moon keeps
      moon.scale.setScalar(moon.position.distanceTo(camera.position) / Math.max(camera.position.length(), 1e-3));
      // behind the planet, it's simply not drawn: seen through the globe it showed as a pale veil over the oceans
      const cam = camera.position, toM = moon.position.clone().sub(cam), L = toM.length(), u = toM.clone().divideScalar(L);
      const along = -cam.dot(u), closest = Math.sqrt(Math.max(0, cam.lengthSq() - along * along));
      moon.visible = !(along > 0 && along < L && closest < 1 + SIZE * moon.scale.x * 0.5);
      sunDir.copy(vec(p.sun[0], p.sun[1], 1)).applyQuaternion(q).normalize();   // lit by the real sun, turned with the globe
    },
  };
}
