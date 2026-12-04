// Conversations page: the live feed from /api/v1/talk (talk.py on the coordinator PC). Refreshes every 20 seconds.
const $ = (id) => document.getElementById(id);
const HOW = { "in person": "In person", phone: "On the phone", online: "Online" };
const ICON = {
  "in person": '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="7" r="3"/><circle cx="16" cy="7" r="3"/><path d="M3 20c0-3 2.2-5 5-5s5 2 5 5M11 20c0-3 2.2-5 5-5s5 2 5 5"/></svg>',
  phone: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h4l2 5-2.5 1.5a11 11 0 0 0 5 5L16 12l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 4 5a2 2 0 0 1 2-2z"/></svg>',
  online: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 5h16v11H9l-5 4z"/></svg>',
};
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const ago = (t) => { const s = Math.max(0, Date.now() / 1000 - t); return s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`; };
let shown = "";
// the fast stream: new lines queue up and drop in one at a time, so it reads as talk going on, not as a page refresh
const queue = [], seen = new Set();
function tick() {
  const t = $("talkTicker");
  if (queue.length && t) {
    const x = queue.shift(), li = document.createElement("li");
    li.innerHTML = `<span class="tk-how" title="${esc(HOW[x.how] || x.how)}">${ICON[x.how] || ""}</span><span class="tk-where">${esc(x.country)}</span>` +
      `<span class="tk-said">${esc(x.said)}${x.english ? `<span class="en">${esc(x.english)}</span>` : ""}</span>`;
    t.prepend(li);
    while (t.children.length > 40) t.lastChild.remove();
  }
  setTimeout(tick, queue.length > 20 ? 180 : queue.length > 6 ? 350 : 700);
}

function card(c) {
  const eng = c.english && c.english.length ? c.english : null;
  const where = c.abroad ? `${esc(c.country)} and ${esc(c.abroad)}` : esc(c.country);
  const rows = c.lines.map(([who, text], i) => `<li class="${who === "B" ? "b" : "a"}"><span class="said">${esc(text)}</span>${eng && eng[i] ? `<span class="en">${esc(eng[i][1])}</span>` : ""}</li>`).join("");
  return `<li class="talk-card">
    <div class="talk-meta"><span class="talk-how">${ICON[c.how] || ""}${HOW[c.how] || esc(c.how)}</span>
      <span class="talk-where">${where}</span><span class="talk-when">${esc(c.lang)} · ${esc(c.date || "")} · ${ago(c.t)}</span></div>
    <p class="talk-who">${esc(c.who)}${c.topic ? `, on ${esc(c.topic)}` : ""}${c.people ? ` <span class="talk-ids">${c.people.map((p) => `${esc(p.id)} (happiness ${Number(p.happiness).toFixed(1)})`).join(" · ")}</span>` : ""}</p>
    <ol class="talk-lines">${rows}</ol>
  </li>`;
}

async function load() {
  let j;
  try { j = await fetch("/api/v1/talk", { cache: "no-store" }).then((r) => r.json()); } catch { j = null; }
  const st = $("talkStatus");
  if (!j) { st.textContent = "Can't reach the coordinator right now."; st.className = "talk-status off"; return; }
  const items = j.items || [];
  if (j.stopped || (!items.length && !(j.stream || []).length)) {
    st.innerHTML = items.length ? `The writer is paused. Showing the last ${items.length} conversations.` : "The writer hasn't started yet. Conversations appear here once it runs on the coordinator PC.";
    st.className = "talk-status off";
  } else {
    st.innerHTML = `<span class="live-dot"></span> Writing now: ${esc(j.model)} on ${esc(j.gpu)}, ${(j.made || 0).toLocaleString()} whole conversations so far`;
    st.className = "talk-status";
  }
  const fresh = (j.stream || []).filter((x) => !seen.has(x.t + x.country + x.said)).reverse();
  for (const x of fresh) { seen.add(x.t + x.country + x.said); queue.push(x); }
  if (queue.length > 60) queue.splice(0, queue.length - 60);
  if (j.rate) $("talkRate").innerHTML = `About <b>${Math.round(j.rate).toLocaleString()}</b> conversations a second in the simulated world${j.said ? ` · ${j.said.toLocaleString()} lines written` : ""}`;
  const n = { "in person": 0, phone: 0, online: 0 };
  for (const c of items) if (c.how in n) n[c.how]++;
  $("talkCounts").innerHTML = items.length ? Object.entries(n).map(([k, v]) => `<span>${ICON[k]}${HOW[k]} <b>${Math.round((100 * v) / items.length)}%</b></span>`).join("") : "";
  const key = items.map((c) => c.t).join(",");
  if (key !== shown) { shown = key; $("talkStream").innerHTML = items.slice(0, 60).map(card).join(""); }
}
$("talkEnglish").addEventListener("change", (e) => document.body.classList.toggle("talk-no-en", !e.target.checked));
load(); setInterval(load, 4000); tick();
