// Where nuclear weapons fell in the simulated world (/api/v1/nuclear): each target as two simple circles on the
// ground: the destroyed city (red) and the wider ring that fallout left uninhabitable (amber, faintly filled). Nobody
// lives inside a closed ring, so the people dots leave it (people.js asks inFallout). The rings shrink back to the
// destroyed city once the land reopens (the engine decides when).
import * as THREE from "/vendor/three.min.js";
import { addLift } from "/terrain.js";

const D = Math.PI / 180, R_EARTH = 6371;
let ZONES = [], GRID = new Map(), STAMP = "";

// is this point inside a closed fallout ring?
export function inFallout(lon, lat) {
  if (!ZONES.length) return false;
  const cell = GRID.get(Math.floor(lon) + ":" + Math.floor(lat));
  if (!cell) return false;
  for (const z of cell) {
    const dla = (lat - z[0]) * D, dlo = (lon - z[1]) * D;
    const h = Math.sin(dla / 2) ** 2 + Math.cos(lat * D) * Math.cos(z[0] * D) * Math.sin(dlo / 2) ** 2;
    if (2 * R_EARTH * Math.asin(Math.min(1, Math.sqrt(h))) <= z[3]) return true;
  }
  return false;
}

function circle(lat, lon, km, r, n = 72) {
  const pts = [], a = km / R_EARTH, la = lat * D, lo = lon * D;
  for (let i = 0; i <= n; i++) {
    const b = (i / n) * 2 * Math.PI;
    const pla = Math.asin(Math.sin(la) * Math.cos(a) + Math.cos(la) * Math.sin(a) * Math.cos(b));
    const plo = lo + Math.atan2(Math.sin(b) * Math.sin(a) * Math.cos(la), Math.cos(a) - Math.sin(la) * Math.sin(pla));
    const phi = plo + Math.PI, c = Math.cos(pla);                  // the globe's own lon/lat → xyz
    pts.push(new THREE.Vector3(-Math.cos(phi) * c * r, Math.sin(pla) * r, Math.sin(phi) * c * r));
  }
  return pts;
}

export function addNuclear(world) {
  const group = new THREE.Group(); world.add(group);
  const blastMat = new THREE.LineBasicMaterial({ color: 0xff4a3a, transparent: true, opacity: 0.95, depthWrite: false });
  const ringMat = new THREE.LineBasicMaterial({ color: 0xffb030, transparent: true, opacity: 0.8, depthWrite: false });
  const fillMat = new THREE.MeshBasicMaterial({ color: 0xffa020, transparent: true, opacity: 0.12, depthWrite: false, side: THREE.DoubleSide });
  [blastMat, ringMat, fillMat].forEach(addLift);

  function draw() {
    group.children.forEach((o) => o.geometry.dispose()); group.clear();
    const r = 1.0003;
    for (const [lat, lon, bk, fk] of ZONES) {
      const ring = circle(lat, lon, fk, r);
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(ring), ringMat));
      group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(circle(lat, lon, bk, r, 36)), blastMat));
      // the faint fill: a fan from the centre to the ring
      const c = circle(lat, lon, 0, r, 1)[0], pos = [];
      for (let i = 0; i < ring.length - 1; i++) pos.push(c.x, c.y, c.z, ring[i].x, ring[i].y, ring[i].z, ring[i + 1].x, ring[i + 1].y, ring[i + 1].z);
      const g = new THREE.BufferGeometry(); g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
      const m = new THREE.Mesh(g, fillMat); m.renderOrder = 2; group.add(m);
    }
  }

  let drawn = null;                                              // what this globe's rings show (a rebuilt globe draws afresh)
  async function load() {
    const j = await fetch("/api/v1/nuclear", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const zones = (j && j.zones) || [];
    const stamp = JSON.stringify(zones.map((z) => [z[0], z[1], z[3]]));
    if (stamp === drawn) return;
    drawn = stamp;
    if (stamp !== STAMP) { STAMP = stamp; ZONES = zones; } else { draw(); return; }
    GRID = new Map();
    for (const z of zones) {                                      // every 1° cell a ring touches
      const dl = z[3] / 111, dn = dl / Math.max(0.15, Math.cos(z[0] * D));
      for (let x = Math.floor(z[1] - dn); x <= Math.floor(z[1] + dn); x++)
        for (let y = Math.floor(z[0] - dl); y <= Math.floor(z[0] + dl); y++) {
          const k = (((x + 180) % 360 + 360) % 360 - 180) + ":" + y;
          if (!GRID.has(k)) GRID.set(k, []); GRID.get(k).push(z);
        }
    }
    draw();
    window.dispatchEvent(new Event("simhorde:nuclear"));          // the people dots leave the closed rings
  }
  load(); const timer = setInterval(load, 60e3);
  return {
    dispose() { clearInterval(timer); world.remove(group); group.children.forEach((o) => o.geometry.dispose()); [blastMat, ringMat, fillMat].forEach((m) => m.dispose()); },
  };
}
