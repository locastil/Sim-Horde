// Real clouds (full screen only, off until you tick it), from NASA's satellite imagery (GIBS), seen in infrared so
// they show day and night and over the poles:
//  - moving: the last hours of the weather satellites over the Americas and the Pacific (GOES-East, GOES-West) and
//    over Asia and Australia (Himawari), looped, so storms turn and fronts sweep as they really did;
//  - still, everywhere else (Europe, Africa, the Indian Ocean) and over the poles: yesterday's pictures from the
//    polar-orbiting VIIRS (NOAA-20), night passes first and day passes where there's no night.
// This is the real sky of the last day, not the simulated world's weather.
import * as THREE from "/vendor/three.min.js";

const W = 1024, H = 512, HOURS = 8;
// each weather satellite and the longitude it sits over (its pictures are sharpest beneath it, and fade at the edge)
const GEO = [["GOES-East_ABI_Band13_Clean_Infrared", -75.2], ["GOES-West_ABI_Band13_Clean_Infrared", -137.2], ["Himawari_AHI_Band13_Clean_Infrared", 140.7]];
const POLAR = ["VIIRS_NOAA20_Brightness_Temp_BandI5_Night", "VIIRS_NOAA20_Brightness_Temp_BandI5_Day"];
const url = (layer, time) => "https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi?SERVICE=WMS&REQUEST=GetMap&VERSION=1.3.0" +
  `&LAYERS=${layer}&STYLES=&CRS=EPSG:4326&BBOX=-90,-180,90,180&WIDTH=${W}&HEIGHT=${H}&FORMAT=image/png&TIME=${time}`;

async function pixels(layer, time) {
  const img = new Image(); img.crossOrigin = "anonymous"; img.src = url(layer, time);
  await img.decode();
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"); x.drawImage(img, 0, 0, W, H);
  return x.getImageData(0, 0, W, H).data;
}

// how cloudy each pixel is, 0-1, or -1 where the picture has nothing
// geostationary infrared: a grey ramp up to about -30°C (darker is warmer: sea, land, then lighter for low and middle
// cloud), then colours for the colder, taller tops (blue, then green, yellow and red for the coldest storms)
function geoCloud(p, k) {
  if (p[k + 3] < 128) return -1;
  const r = p[k], g = p[k + 1], b = p[k + 2], hi = Math.max(r, g, b), lo = Math.min(r, g, b);
  if (hi - lo > 46) return b >= r && b >= g ? 0.75 : 1;
  return Math.max(0, Math.min(1, (lo - 140) / 80));
}
// VIIRS infrared: a ramp from pale (warm ground) to deep purple (cold cloud tops)
function polarCloud(p, k) {
  if (p[k + 3] < 128 || p[k] + p[k + 1] + p[k + 2] < 12) return -1;
  const lum = (0.3 * p[k] + 0.59 * p[k + 1] + 0.11 * p[k + 2]) / 255;
  return Math.max(0, Math.min(1, (0.72 - lum) / 0.4));
}

export async function build(onStill, onFrames) {
  // still: VIIRS night, then day where night has nothing
  const day = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
  const pol = await Promise.all(POLAR.map((l) => pixels(l, day).catch(() => null)));
  const still = new Float32Array(W * H).fill(-1);
  for (const p of pol) {
    if (!p) continue;
    for (let i = 0; i < W * H; i++) if (still[i] < 0) still[i] = polarCloud(p, i * 4);
  }
  onStill(still);
  // moving: the geostationary satellites, hourly, ending a few hours ago (their pictures take a while to arrive)
  const end = new Date(Date.now() - 3 * 3600e3); end.setUTCMinutes(0, 0, 0);
  const times = Array.from({ length: HOURS }, (_, h) => new Date(end - (HOURS - 1 - h) * 3600e3).toISOString().replace(".000", ""));
  const frames = [];
  for (const t of times) {
    const got = await Promise.all(GEO.map(([l]) => pixels(l, t).catch(() => null)));
    if (got.every((g) => !g)) continue;
    const f = Float32Array.from(still);
    for (let j = 0; j < H; j++) {
      const lat = (90 - (j + 0.5) / H * 180) * Math.PI / 180;
      for (let i = 0; i < W; i++) {
        const lon = ((i + 0.5) / W * 360 - 180) * Math.PI / 180, n = j * W + i;
        let sum = 0, wsum = 0;
        got.forEach((g, s) => {
          if (!g) return;
          const v = geoCloud(g, n * 4); if (v < 0) return;
          // how far from the point beneath the satellite: full weight within 55°, none by 72°, blending into the still
          const ang = Math.acos(Math.cos(lat) * Math.cos(lon - GEO[s][1] * Math.PI / 180)) * 180 / Math.PI;
          const w = Math.max(0, Math.min(1, (72 - ang) / 17)); sum += v * w; wsum += w;
        });
        if (wsum > 0) { const w = Math.min(1, wsum), base = Math.max(0, still[n]); f[n] = base * (1 - w) + (sum / wsum) * w; }
      }
    }
    frames.push(f);
  }
  if (frames.length > 1) onFrames(frames);
}

export function texture(cloud) {
  const c = document.createElement("canvas"); c.width = W; c.height = H;
  const x = c.getContext("2d"), d = x.createImageData(W, H), p = d.data;
  for (let i = 0; i < W * H; i++) {
    let a = Math.max(0, cloud[i]); a = a * a * (3 - 2 * a);
    const k = i * 4, v = 215 + 40 * a;
    p[k] = v; p[k + 1] = v; p[k + 2] = Math.min(255, v + 5); p[k + 3] = 240 * a;
  }
  x.putImageData(d, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

export function addWeather(world) {
  const blank = texture(new Float32Array(W * H));
  // two pictures, blended: the loop glides from each hour to the next
  const mat = new THREE.ShaderMaterial({
    uniforms: { a: { value: blank }, b: { value: blank }, mixAB: { value: 0 }, opacity: { value: 0 } },
    transparent: true, depthWrite: false,
    vertexShader: "#include <common>\n#include <logdepthbuf_pars_vertex>\nvarying vec2 vUv; varying vec3 vV; void main(){ vUv = uv; vV = normalize(normalMatrix * normal); gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0);\n#include <logdepthbuf_vertex>\n}",
    fragmentShader: "#include <logdepthbuf_pars_fragment>\nuniform sampler2D a; uniform sampler2D b; uniform float mixAB; uniform float opacity; varying vec2 vUv; varying vec3 vV; void main(){\n#include <logdepthbuf_fragment>\nvec4 c = mix(texture2D(a, vUv), texture2D(b, vUv), mixAB); float edge = 0.75 + 0.25 * clamp(normalize(vV).z, 0.0, 1.0); gl_FragColor = vec4(c.rgb * edge, c.a * opacity); }",
  });
  // the pictures are centred on 0° longitude, the same as the globe's own texture
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(1.01, 128, 64), mat);
  clouds.renderOrder = 5; clouds.visible = false;
  world.add(clouds);
  let gone = false, fade = 0, ready = false, frames = null, clock = 0, stillTex = null;
  build(
    (still) => { if (gone) return; stillTex = texture(still); mat.uniforms.a.value = mat.uniforms.b.value = stillTex; ready = true; },
    (fr) => { if (gone) return; frames = fr.map(texture); },
  ).catch(() => console.warn("The satellite clouds didn't load (NASA GIBS)."));
  return {
    update(dt, alt) {
      if (!ready) return;
      fade = Math.min(1, fade + dt * 1.5);
      mat.uniforms.opacity.value = fade * Math.max(0, Math.min(1, (alt - 0.04) / 0.35));   // clouds part as you zoom down to the streets
      clouds.visible = mat.uniforms.opacity.value > 0.01;
      if (frames) {                                          // about 1.5 seconds an hour, then round again
        clock = (clock + dt / 1.5) % frames.length;
        const i = Math.floor(clock), j = (i + 1) % frames.length;
        mat.uniforms.a.value = frames[i]; mat.uniforms.b.value = frames[j];
        mat.uniforms.mixAB.value = j === 0 ? 0 : clock - i;  // no blend from the last hour back to the first
      }
    },
    dispose() {
      gone = true; world.remove(clouds); clouds.geometry.dispose();
      new Set([blank, stillTex, ...(frames || [])]).forEach((t) => t && t.dispose()); mat.dispose();
    },
  };
}
