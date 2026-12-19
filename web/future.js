// The simulated world's building projects on the globe (Dec 18, 2026): high-speed lines along the ground from city to city, and a
// point of light for each new city, solar farm, sea wall, fusion plant, spaceport and space elevator. Built where the
// simulation's economies are rich and growing (a game rule, not data: see FUTURE in world_engine.py). Ones still being
// built pulse faintly; finished ones shine steadily.
import * as THREE from "/vendor/three.min.js";

const COLOR = { rail: 0xffffff, newcity: 0xffe08a, solar: 0xffc24d, seawall: 0x6fe0d0, fusion: 0xd59bff, spaceport: 0xffffff, elevator: 0xffffff };
const R = 1.0025, RAIL = 1.0008;            // points sit just above the ground; rail lines on it
const xyz = (lat, lon, r = R) => {
  const a = lat * Math.PI / 180, phi = (lon + 180) * Math.PI / 180, c = Math.cos(a);   // as the globe's own (globe.js)
  return new THREE.Vector3(-Math.cos(phi) * c * r, Math.sin(a) * r, Math.sin(phi) * c * r);
};

export function addFuture(world) {
  const group = new THREE.Group(); group.renderOrder = 3; world.add(group);
  const pos = xyz;
  let pts = null, building = [];
  function clear() {
    for (const o of [...group.children]) { group.remove(o); o.geometry.dispose(); o.material.dispose(); }
    pts = null; building = [];
  }
  function set(projects) {
    clear();
    if (!projects || !projects.length) return;
    const P = [], C = [];
    for (const [kind, , a, b, state, , via] of projects) {
      const col = new THREE.Color(COLOR[kind] || 0xffffff);
      if (kind === "rail" && b) {
        // a railway, not a flight: from city to city along the way (the engine's route), each hop flat on the ground
        const stops = [a, ...(via || []), b], line = [];
        for (let k = 0; k + 1 < stops.length; k++) {
          const A = pos(stops[k][0], stops[k][1]).normalize(), B = pos(stops[k + 1][0], stops[k + 1][1]).normalize();
          const ang = A.angleTo(B), n = Math.max(4, Math.round(ang * 400));
          for (let i = k ? 1 : 0; i <= n; i++) {
            const t = i / n, v = A.clone().multiplyScalar(Math.sin((1 - t) * ang)).add(B.clone().multiplyScalar(Math.sin(t * ang))).divideScalar(Math.sin(ang) || 1);
            line.push(v.normalize().multiplyScalar(RAIL));
          }
        }
        const m = new THREE.LineBasicMaterial({ color: col, transparent: true, opacity: state ? 0.45 : 0.2, depthWrite: false });   // faded white
        m.userData.full = state ? 0.45 : 0.2;
        const l = new THREE.Line(new THREE.BufferGeometry().setFromPoints(line), m);
        group.add(l); if (!state) building.push(m);
      } else {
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
      if (pts) pts.material.size = alt > 1.2 ? 4 : alt > 0.3 ? 5 : 7;
    },
    dispose() { clear(); world.remove(group); },
  };
}
