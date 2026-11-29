// An example weather layer (full screen only, off until you tick it): clouds drawn around the planet in the patterns
// real weather keeps — a band of storm clouds along the equator, clear skies over the subtropical deserts and oceans,
// long frontal bands in the westerlies, and a few tropical cyclones in this season's basins. It's an illustration of
// what a weather layer could look like, not a forecast and not yet part of the simulation.
import * as THREE from "/vendor/three.min.js";

const D = Math.PI / 180;
// tropical cyclones (lat, lon, size in degrees, turning: +1 north/anticlockwise, -1 south/clockwise)
const STORMS = [[-15, 65, 7, -1], [-17, 118, 6, -1], [-19, 172, 5, -1], [14, 133, 5, 1]];

function cloudMap() {
  const W = 2048, H = 1024, c = document.createElement("canvas"); c.width = W; c.height = H;
  let s = 29; const rnd = () => ((s = (s * 16807) % 2147483647) / 2147483647);
  const G = 128, grid = Float32Array.from({ length: G * G }, rnd);
  const noise = (u, v, f) => {
    const X = u * f, Y = v * f, xi = Math.floor(X), yi = Math.floor(Y), fx = X - xi, fy = Y - yi;
    const at = (a, b) => grid[(((b % G) + G) % G) * G + ((((a % f) + f) % f) % G)];
    const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
    const t = at(xi, yi) + (at(xi + 1, yi) - at(xi, yi)) * sx, b = at(xi, yi + 1) + (at(xi + 1, yi + 1) - at(xi, yi + 1)) * sx;
    return t + (b - t) * sy;
  };
  const fbm = (u, v, f0, n = 5) => { let t = 0, a = 0.5, f = f0, sum = 0; for (let k = 0; k < n; k++) { t += a * noise(u, v, f); sum += a; a *= 0.5; f *= 2; } return t / sum; };
  const img = c.getContext("2d").createImageData(W, H), px = img.data;
  const storms = STORMS.map(([la, lo, r, turn]) => [la * D, lo * D, r * D, turn]);
  for (let j = 0; j < H; j++) {
    const lat = (0.5 - (j + 0.5) / H) * Math.PI, la = lat / D, cl = Math.cos(lat), v = j / H;
    // how cloudy each latitude tends to be: the equator's storm band, dry subtropics, the westerlies, the poles
    const band = 0.30 * Math.exp(-((la - 5) ** 2) / 60) + 0.12 * Math.exp(-((la + 3) ** 2) / 40)
      - 0.28 * Math.exp(-((Math.abs(la) - 24) ** 2) / 70)
      + 0.30 * Math.exp(-((Math.abs(la) - 52) ** 2) / 120) + 0.08;
    for (let i = 0; i < W; i++) {
      const u = i / W, lon = (u - 0.5) * 2 * Math.PI;
      // the westerlies stretch clouds east-west into long bands; the tropics break them into puffy clusters
      const stretch = Math.abs(la) > 30 ? 2.6 : 1;
      let d = fbm(u * stretch, v + 0.25 * fbm(u, v, 3, 3), 12, 6) + band - 0.5;
      // fronts: a few long curving bands sweeping across the mid-latitudes
      if (Math.abs(la) > 28 && Math.abs(la) < 66) {
        const wave = Math.sin(lon * 5 + Math.sign(la) * 1.7 + 4 * fbm(u, v, 2, 3)) * 0.5 + 0.5;
        d += 0.22 * Math.pow(wave, 6);
      }
      for (const [sla, slo, r, turn] of storms) {            // spiral arms round a clear eye
        let dl = lon - slo; dl -= 2 * Math.PI * Math.round(dl / (2 * Math.PI));
        const dx = dl * cl, dy = lat - sla, rr = Math.hypot(dx, dy) / r;
        if (rr < 2.2) {
          const ang = Math.atan2(dy, dx), arm = Math.sin(turn * ang * 2 + Math.log(rr + 0.05) * 5) * 0.5 + 0.5;
          const core = Math.exp(-rr * rr * 1.4), eye = 1 - Math.exp(-(rr * rr) / 0.012);
          d += (0.55 * core + 0.35 * arm * Math.max(0, 1 - rr / 2.2)) * eye - (1 - eye) * 0.6;
        }
      }
      const fine = fbm(u + 0.5, v + 0.5, 96, 3);                // small-scale billows and breaks
      const a = Math.max(0, Math.min(1, (d - 0.1 + 0.18 * (fine - 0.5)) / 0.2)) * (0.55 + 0.45 * fine);
      const k = (j * W + i) * 4, g = 236 + 19 * a;
      px[k] = g; px[k + 1] = g; px[k + 2] = 255; px[k + 3] = 255 * Math.pow(a, 1.15) * 0.9;
    }
  }
  c.getContext("2d").putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.wrapS = THREE.RepeatWrapping; t.anisotropy = 4;
  return t;
}

export function addWeather(world, lit) {
  const opts = { map: cloudMap(), transparent: true, depthWrite: false };
  const mat = lit ? new THREE.MeshLambertMaterial(opts) : new THREE.MeshBasicMaterial(opts);
  // the cloud map is drawn with 0° longitude in the middle, the same as the globe's own texture
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.012, 128, 64), mat);
  clouds.renderOrder = 5;
  world.add(clouds);
  return {
    update(dt, alt) {
      clouds.rotation.y += dt * 0.0025;                     // the whole sky drifts slowly east
      mat.opacity = Math.max(0, Math.min(1, (alt - 0.04) / 0.35));   // clouds part as you zoom down to the streets
      clouds.visible = mat.opacity > 0.01;
    },
    dispose() { world.remove(clouds); clouds.geometry.dispose(); mat.map.dispose(); mat.dispose(); },
  };
}
