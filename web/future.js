// The simulated world's building projects on the globe (Dec 18, 2026): high-speed lines along the ground from city to city, and a
// point of light for each new city, solar farm, sea wall, fusion plant, spaceport and space elevator. Built where the
// simulation's economies are rich and growing (a game rule, not data: see FUTURE in world_engine.py). Ones still being
// built pulse faintly; finished ones shine steadily.
// Floating ocean cities (Dec 20, 2026): a pale hexagonal platform out at sea, about 12 km across, ringed with light;
// half size while being built. If the engine's spot lands on the shore, it moves to the nearest open water.
import * as THREE from "/vendor/three.min.js";
import { countryIds } from "/lights.js";

const COLOR = { rail: 0xffffff, newcity: 0xffe08a, solar: 0xffc24d, seawall: 0x6fe0d0, fusion: 0xd59bff, spaceport: 0xffffff, elevator: 0xffffff, seacity: 0x8fe3ff };
const SEA_R = 6 / 6371;                     // a floating city's platform: 6 km out from its middle (in globe radii)
let ids = null;
countryIds().then((r) => { ids = r; });
// the nearest open water to a spot (the countries' map: 2048 x 1024, about 20 km a pixel), one pixel off the coast
function toSea(lat, lon) {
  if (!ids) return [lat, lon];
  const W = 2048, H = 1024, at = (x, y) => ids.idx[Math.max(0, Math.min(H - 1, y)) * W + ((x % W) + W) % W];
  const x0 = Math.floor((lon + 180) / 360 * W), y0 = Math.floor((90 - lat) / 180 * H);
  if (!at(x0, y0) && !at(x0 + 1, y0) && !at(x0 - 1, y0) && !at(x0, y0 + 1) && !at(x0, y0 - 1)) return [lat, lon];
  for (let r = 1; r <= 10; r++) {
    let best = null;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) !== r || at(x0 + dx, y0 + dy)) continue;
      const d = dx * dx + dy * dy; if (!best || d < best[2]) best = [dx, dy, d];
    }
    if (best) {
      const k = (r + 1) / r, x = x0 + best[0] * k, y = y0 + best[1] * k;      // a little farther out, off the shore
      return [90 - (y + 0.5) / H * 180, (x + 0.5) / W * 360 - 180];
    }
  }
  return [lat, lon];
}
const R = 1.0025, RAIL = 1.0008;            // points sit just above the ground; rail lines on it
const TIE_GAP = 15 / 6371, TIE_HALF = 4 / 6371;   // cross-ties every 15 km, 8 km across (in globe radii); shown up close
const xyz = (lat, lon, r = R) => {
  const a = lat * Math.PI / 180, phi = (lon + 180) * Math.PI / 180, c = Math.cos(a);   // as the globe's own (globe.js)
  return new THREE.Vector3(-Math.cos(phi) * c * r, Math.sin(a) * r, Math.sin(phi) * c * r);
};

export function addFuture(world) {
  const group = new THREE.Group(); group.renderOrder = 3; world.add(group);
  const pos = xyz;
  let pts = null, building = [], ties = [], last = null, waited = false;
  function clear() {
    for (const o of [...group.children]) { group.remove(o); o.geometry.dispose(); o.material.dispose(); }
    pts = null; building = []; ties = [];
  }
  function set(projects) {
    last = projects;
    if (!ids && !waited) { waited = true; countryIds().then(() => { if (last) set(last); }); }
    clear();
    if (!projects || !projects.length) return;
    const P = [], C = [];
    for (let [kind, , a, b, state, , via] of projects) {
      const col = new THREE.Color(COLOR[kind] || 0xffffff);
      if (kind === "rail" && b) {
        // a railway, not a flight: from city to city along the way (the engine's route), each hop flat on the ground
        const stops = [a, ...(via || []), b], line = [], tie = [];
        const slerp = (A, B, ang, t) => A.clone().multiplyScalar(Math.sin((1 - t) * ang)).add(B.clone().multiplyScalar(Math.sin(t * ang))).divideScalar(Math.sin(ang) || 1).normalize();
        for (let k = 0; k + 1 < stops.length; k++) {
          const A = pos(stops[k][0], stops[k][1]).normalize(), B = pos(stops[k + 1][0], stops[k + 1][1]).normalize();
          const ang = A.angleTo(B), n = Math.max(4, Math.round(ang * 400));
          for (let i = k ? 1 : 0; i <= n; i++) line.push(slerp(A, B, ang, i / n).multiplyScalar(RAIL));
          // cross-ties, as railways are drawn on maps: one every TIE_GAP km, TIE_HALF km to each side
          const nt = Math.floor(ang / TIE_GAP);
          for (let i = 1; i < nt; i++) {
            const v = slerp(A, B, ang, i / nt), w = slerp(A, B, ang, Math.min(1, i / nt + 0.001));
            const side = new THREE.Vector3().crossVectors(v, w.sub(v)).normalize().multiplyScalar(TIE_HALF);
            tie.push(v.clone().add(side).normalize().multiplyScalar(RAIL), v.clone().sub(side).normalize().multiplyScalar(RAIL));
          }
        }
        const m = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: state ? 0.45 : 0.2, depthWrite: false });   // faded white
        m.userData.full = state ? 0.45 : 0.2;
        group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(line), m));
        if (tie.length) { const t = new THREE.LineSegments(new THREE.BufferGeometry().setFromPoints(tie), m); t.userData.tie = true; group.add(t); ties.push(t); }
        if (!state) building.push(m);
      } else {
        if (kind === "seacity") {
          a = toSea(a[0], a[1]);
          const k = state ? 1 : 0.5, c = pos(a[0], a[1], 1.0004);
          const deck = new THREE.Mesh(new THREE.CircleGeometry(SEA_R * k, 6),
            new THREE.MeshBasicMaterial({ color: 0xc8d1d9, transparent: true, opacity: state ? 0.92 : 0.5, depthWrite: false, side: THREE.DoubleSide }));
          const hex = []; for (let i = 0; i < 6; i++) { const t = i * Math.PI / 3; hex.push(new THREE.Vector3(Math.cos(t), Math.sin(t), 0).multiplyScalar(SEA_R * k * 1.08)); }
          const rim = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(hex),
            new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: 0.9, depthWrite: false }));
          // a ring of buildings and a park in the middle, a little above the deck
          const ring = new THREE.Mesh(new THREE.RingGeometry(SEA_R * k * 0.38, SEA_R * k * 0.78, 6),
            new THREE.MeshBasicMaterial({ color: 0x8a949e, transparent: true, opacity: state ? 0.95 : 0.4, depthWrite: false, side: THREE.DoubleSide }));
          const park = new THREE.Mesh(new THREE.CircleGeometry(SEA_R * k * 0.3, 24),
            new THREE.MeshBasicMaterial({ color: 0x5f8f5a, transparent: true, opacity: state ? 0.95 : 0.0, depthWrite: false, side: THREE.DoubleSide }));
          ring.position.copy(pos(a[0], a[1], 1.00045)); park.position.copy(pos(a[0], a[1], 1.0005));
          for (const o of [deck, rim, ring, park]) { if (o !== ring && o !== park) o.position.copy(c); o.lookAt(o.position.clone().multiplyScalar(2)); group.add(o); }
          if (!state) building.push(rim.material);
        }
        const p = pos(a[0], a[1]); P.push(p.x, p.y, p.z);
        const k = state ? 1 : 0.4; C.push(col.r * k, col.g * k, col.b * k);
      }
    }
    if (P.length) {
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.Float32BufferAttribute(P, 3)); g.setAttribute("color", new THREE.Float32BufferAttribute(C, 3));
      pts = new THREE.Points(g, new THREE.PointsMaterial({ size: 5, sizeAttenuation: false, vertexColors: true, transparent: true, opacity: 0.95, depthWrite: false, blending: THREE.AdditiveBlending }));
      group.add(pts);
    }
  }
  return {
    set,
    update(now, alt) {
      const s = Math.sin(now / 600) * 0.5 + 0.5;
      for (const m of building) m.opacity = 0.12 + 0.16 * s;
      group.visible = alt < 3.5;                         // from far out the dots would only be noise
      for (const t of ties) t.visible = alt < 0.6;       // ties only up close; farther out they'd blur the line into a smear
      if (pts) pts.material.size = alt > 1.2 ? 4 : alt > 0.3 ? 5 : 7;
    },
    dispose() { clear(); world.remove(group); },
  };
}
