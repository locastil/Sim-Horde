// Real clouds (full screen only, off until you tick it): yesterday's whole-world satellite picture from NASA
// (VIIRS on NOAA-20, via NASA's Global Imagery Browse Services, GIBS), with the land and sea taken out so only the
// clouds lie over the globe. They're the real sky of the most recent full day, not the simulated world's weather.
import * as THREE from "/vendor/three.min.js";

const LAYER = "VIIRS_NOAA20_CorrectedReflectance_TrueColor";
const url = (day) => "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0" +
  `&LAYERS=${LAYER}&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=2048&HEIGHT=1024&FORMAT=image/jpeg&TIME=${day}`;
export const cloudDay = () => new Date(Date.now() - 864e5).toISOString().slice(0, 10);   // yesterday (UTC): a full day of passes

async function cloudMap() {
  const img = new Image(); img.crossOrigin = "anonymous"; img.src = url(cloudDay());
  await img.decode();
  const W = img.width, H = img.height, c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"); x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, W, H), p = d.data;
  for (let j = 0; j < H; j++) {
    const lat = 90 - (j + 0.5) / H * 180;
    // Antarctica's ice is as white as cloud from above, so the far south keeps only a little
    const ice = lat < -62 ? 0.2 : 1;
    for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 4, r = p[k] / 255, g = p[k + 1] / 255, b = p[k + 2] / 255;
      const lo = Math.min(r, g, b), hi = Math.max(r, g, b), sat = hi > 0 ? (hi - lo) / hi : 0;
      // clouds are bright and colourless; land, sea, deserts and the gaps between passes are darker or tinted
      let a = Math.max(0, Math.min(1, (lo - 0.3) / 0.42));
      a = a * a * (3 - 2 * a) * Math.max(0, 1 - sat * 2.2) * ice;
      const v = 200 + 55 * Math.min(1, hi * 1.1);
      p[k] = v; p[k + 1] = v; p[k + 2] = Math.min(255, v + 4); p[k + 3] = 255 * a;
    }
  }
  x.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export function addWeather(world, lit) {
  const opts = { transparent: true, depthWrite: false, opacity: 0 };
  const mat = lit ? new THREE.MeshLambertMaterial(opts) : new THREE.MeshBasicMaterial(opts);
  // the picture is centred on 0° longitude, the same as the globe's own texture
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.01, 128, 64), mat);
  clouds.renderOrder = 5; clouds.visible = false;
  world.add(clouds);
  let ready = false, gone = false, fade = 0;
  cloudMap().then((t) => { if (gone) { t.dispose(); return; } mat.map = t; mat.needsUpdate = true; ready = true; })
    .catch(() => console.warn("The satellite clouds didn't load (NASA GIBS)."));
  return {
    update(dt, alt) {
      if (!ready) return;
      fade = Math.min(1, fade + dt * 1.5);                   // ease in once loaded
      mat.opacity = fade * Math.max(0, Math.min(1, (alt - 0.04) / 0.35));   // clouds part as you zoom down to the streets
      clouds.visible = mat.opacity > 0.01;
    },
    dispose() { gone = true; world.remove(clouds); clouds.geometry.dispose(); if (mat.map) mat.map.dispose(); mat.dispose(); },
  };
}
