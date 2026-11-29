// The moon, for the globe (being tried out: only with ?moon=1 in the address).
// It sits where the real moon would be over the simulation's calendar, glides through each simulated month in
// the time that month takes to run, and shows the right phase, lit from the real direction of the sun.
// Its surface is drawn here (plains and craters), so there's no picture to license. It's closer and bigger than
// the real thing (that's 60 Earth-widths away) so it can be seen at all.
import * as THREE from "/vendor/three.min.js";

const D = Math.PI / 180;
const DIST = 7.5, SIZE = 0.27;                    // in Earth radii: the real size, much closer than real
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
  const sun = sub((L + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D, 0);
  const Lm = 218.316 + 13.176396 * d, Mm = (134.963 + 13.064993 * d) * D, F = (93.272 + 13.22935 * d) * D;
  const moon = sub((Lm + 6.289 * Math.sin(Mm)) * D, 5.128 * Math.sin(F) * D);
  return { sun, moon };
}

function surface() {                              // grey highlands, darker "seas", and craters
  const W = 1024, H = 512, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d");
  let s = 7; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  x.fillStyle = "#a9a7a2"; x.fillRect(0, 0, W, H);
  for (let i = 0; i < 2400; i++) {                // grain
    const v = 150 + Math.floor(rnd() * 40); x.fillStyle = `rgba(${v},${v},${v - 4},0.18)`;
    x.beginPath(); x.arc(rnd() * W, rnd() * H, 2 + rnd() * 10, 0, 6.283); x.fill();
  }
  for (let i = 0; i < 9; i++) {                   // seas: broad dark patches
    const cx = rnd() * W, cy = H * (0.25 + rnd() * 0.5), r = 50 + rnd() * 110;
    const gr = x.createRadialGradient(cx, cy, r * 0.2, cx, cy, r);
    gr.addColorStop(0, "rgba(70,70,72,0.55)"); gr.addColorStop(1, "rgba(70,70,72,0)");
    x.fillStyle = gr; x.beginPath(); x.ellipse(cx, cy, r * 1.3, r, rnd() * 3, 0, 6.283); x.fill();
  }
  for (let i = 0; i < 420; i++) {                 // craters: a dark floor and a bright rim on one side
    const cx = rnd() * W, cy = H * (0.06 + rnd() * 0.88), r = Math.pow(rnd(), 2.5) * 26 + 1.5;
    x.fillStyle = "rgba(60,60,62,0.35)"; x.beginPath(); x.arc(cx, cy, r, 0, 6.283); x.fill();
    x.strokeStyle = "rgba(230,228,222,0.45)"; x.lineWidth = Math.max(1, r * 0.18);
    x.beginPath(); x.arc(cx, cy, r, 3.6, 5.9); x.stroke();
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export function addMoon(world) {
  const sunDir = new THREE.Vector3(1, 0, 0);
  const mat = new THREE.ShaderMaterial({
    uniforms: { map: { value: surface() }, sun: { value: sunDir } },
    vertexShader: "varying vec2 vUv; varying vec3 vN; void main(){ vUv = uv; vN = normal; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }",
    // lit by the sun on one side, with faint earthshine on the dark side
    fragmentShader: "uniform sampler2D map; uniform vec3 sun; varying vec2 vUv; varying vec3 vN; void main(){ float l = smoothstep(-0.06, 0.12, dot(normalize(vN), sun)); vec3 c = texture2D(map, vUv).rgb; gl_FragColor = vec4(c * (0.045 + 0.955 * l), 1.0); }",
  });
  const moon = new THREE.Mesh(new THREE.SphereGeometry(SIZE, 48, 24), mat);
  moon.visible = false;
  world.add(moon);
  let base = null, secs = 300, t0 = 0;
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
      moon.position.copy(vec(p.moon[0], p.moon[1], DIST));
      sunDir.copy(vec(p.sun[0], p.sun[1], 1)).normalize();
    },
  };
}
