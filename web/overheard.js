// "Conversations" on the front page, under the World Exchange: the live stream of what the simulated people are saying
// (/api/v1/talk, written by talk.py on the coordinator's machine). Lines drop in one at a time. Hidden if the writer
// has never run.
const box = document.getElementById("overheard"), list = document.getElementById("ohTicker"), rate = document.getElementById("ohRate");
const HOW = { "in person": "In person", phone: "On the phone", online: "Online" };
const ICON = {
  "in person": '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="7" r="3"/><circle cx="16" cy="7" r="3"/><path d="M3 20c0-3 2.2-5 5-5s5 2 5 5M11 20c0-3 2.2-5 5-5s5 2 5 5"/></svg>',
  phone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h4l2 5-2.5 1.5a11 11 0 0 0 5 5L16 12l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z"/></svg>',
  online: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
};
// the simulated world's own social platforms: invented names and logos, one each, so a platform is easy to follow
const LOGO = {
  Ripple: ["#0FA3B1", '<circle cx="12" cy="12" r="2.2" fill="#fff"/><path d="M7.5 12a4.5 4.5 0 0 1 9 0M4.5 12a7.5 7.5 0 0 1 15 0" fill="none" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>'],
  Bloom: ["#E8506E", '<g fill="#fff"><circle cx="12" cy="7.2" r="2.6"/><circle cx="16.6" cy="10.6" r="2.6"/><circle cx="14.8" cy="16" r="2.6"/><circle cx="9.2" cy="16" r="2.6"/><circle cx="7.4" cy="10.6" r="2.6"/></g><circle cx="12" cy="12" r="1.9" fill="#E8506E"/>'],
  Murmur: ["#5B5BD6", '<path d="M5 7.5h14v8H11l-4 3v-3H5z" fill="#fff"/><g fill="#5B5BD6"><circle cx="9" cy="11.5" r="1.1"/><circle cx="12" cy="11.5" r="1.1"/><circle cx="15" cy="11.5" r="1.1"/></g>'],
  Kettle: ["#E08A00", '<path d="M8 10h8l1.2 7.5H6.8zM10 8.2h4" fill="#fff" stroke="#fff" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/><path d="M17 11.5l2.6-1.6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/>'],
  Pebble: ["#4F8A5B", '<g fill="#fff"><ellipse cx="12" cy="16.5" rx="6" ry="2.6"/><ellipse cx="12.5" cy="11.6" rx="4.3" ry="2.1"/><ellipse cx="11.6" cy="7.6" rx="2.6" ry="1.5"/></g>'],
  Lantern: ["#C2410C", '<path d="M10 5.5h4M12 5.5v1.7" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/><path d="M8.5 9a3.5 3.5 0 0 1 7 0v6a3.5 3.5 0 0 1-7 0z" fill="#fff"/><path d="M10 18.8h4" stroke="#fff" stroke-width="1.6" stroke-linecap="round"/><circle cx="12" cy="12" r="1.5" fill="#C2410C"/>'],
};
const logo = (name) => { const L = LOGO[name]; return L ? `<svg class="tk-logo" viewBox="0 0 24 24" aria-hidden="true"><rect width="24" height="24" rx="6" fill="${L[0]}"/>${L[1]}</svg>` : ICON.online; };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const queue = [], seen = new Set();
let first = true;

function tick() {
  if (queue.length) {
    const x = queue.shift(), li = document.createElement("li");
    li.innerHTML = x.how === "post"
      ? `<span class="tk-how" title="Posted on ${esc(x.platform)}">${logo(x.platform)}</span><span class="tk-where">${esc(x.country)}</span><span class="tk-said"><span class="tk-plat">${esc(x.platform)}</span>${esc(x.said)}</span>`
      : `<span class="tk-how" title="${esc(HOW[x.how] || x.how)}">${ICON[x.how] || ""}</span><span class="tk-where">${esc(x.country)}</span><span class="tk-said">${esc(x.said)}</span>`;
    list.prepend(li);
    while (list.children.length > 14) list.lastChild.remove();
  }
  setTimeout(tick, queue.length > 20 ? 200 : queue.length > 6 ? 450 : 900);
}

async function load() {
  let j = null;
  try { j = await fetch("/api/v1/talk", { cache: "no-store" }).then((r) => r.json()); } catch { /* coordinator away */ }
  const s = (j && j.stream) || [];
  if (!s.length) return;
  box.hidden = false;
  let fresh = s.filter((x) => !seen.has(x.t + x.country + x.said));
  if (first) { fresh = fresh.slice(0, 14); first = false; }        // start with a screenful, newest on top
  for (const x of fresh.reverse()) { seen.add(x.t + x.country + x.said); queue.push(x); }
  if (queue.length > 40) queue.splice(0, queue.length - 40);
  if (j.rate) rate.innerHTML = `About <b>${Math.round(j.rate).toLocaleString()}</b> conversations a second${j.stopped ? " · paused" : ""}`;
}
if (box && list) { load(); setInterval(load, 5000); tick(); }

// the "Show" menu at the top of Live: the World Exchange or Conversations, one at a time (remembered on this device)
const live = document.getElementById("live"), pick = document.getElementById("livePick");
if (live && pick) {
  let v = "exchange";
  try { v = localStorage.getItem("simhorde.live") || v; } catch { /* storage off */ }
  if (![...pick.options].some((o) => o.value === v)) v = "exchange";
  pick.value = v; live.dataset.view = v;
  pick.addEventListener("change", () => {
    live.dataset.view = pick.value;
    try { localStorage.setItem("simhorde.live", pick.value); } catch { /* storage off */ }
  });
}
