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
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const queue = [], seen = new Set();
let first = true;

function tick() {
  if (queue.length) {
    const x = queue.shift(), li = document.createElement("li");
    li.innerHTML = `<span class="tk-how" title="${esc(HOW[x.how] || x.how)}">${ICON[x.how] || ""}</span><span class="tk-where">${esc(x.country)}</span><span class="tk-said">${esc(x.said)}</span>`;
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
