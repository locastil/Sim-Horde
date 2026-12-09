(() => {
  const $ = (id) => document.getElementById(id);
  const api = (p) => fetch("/api/v1/" + p, { cache: "no-store" }).then((r) => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const fmt = new Intl.NumberFormat("en-US");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function ago(s) {
    if (s < 45) return "just now";
    if (s < 3600) return Math.round(s / 60) + " min ago";
    if (s < 86400) return Math.round(s / 3600) + " h ago";
    return Math.round(s / 86400) + " d ago";
  }
  function big(n) {
    if (n >= 1e12) return (n / 1e12).toFixed(1) + " trillion";
    if (n >= 1e9) return (n / 1e9).toFixed(1) + " billion";
    if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e8 ? 0 : 1) + " million";
    return fmt.format(Math.round(n));
  }
  const plural = (n, one, many) => `${fmt.format(n)} ${n === 1 ? one : many}`;
  const hw = (g) => esc((g || "").replace(/^NVIDIA /, "").replace(/GeForce /, ""));

  /* ---------- live sentence ---------- */
  function liveLine(s) {
    const el = $("liveLine");
    if (!s.workers_online && !s.runs_done) {
      el.innerHTML = `<span class="live-dot off"></span>No devices are powering the world yet. Be the first.`;
      return;
    }
    const on = s.workers_online;
    const gpus = on ? `<b>${plural(on, "device is", "devices are")}</b> powering the world right now` + (s.vram_online ? `, with ${s.vram_online} GB of memory between them` : "") : "No devices are powering the world this minute";
    el.innerHTML = `<span class="live-dot${on ? "" : " off"}"></span>${gpus}.`
      + (s.hours_total != null ? ` Together volunteers have given <b>${fmt.format(Math.round(s.hours_total))} hours</b> of computing time.` : "");
    if (s.avg_secs) $("avgTime").textContent = `${Math.round(s.avg_secs)} seconds on average so far, across everyone's hardware for California tuning jobs`;
  }

  function recent(s) {
    if (!$("recent")) return;
    const tb = $("recent").tBodies[0];
    if (!s.recent.length) return;
    tb.innerHTML = s.recent.map((r) => `<tr>
      <td>${fmt.format(r.id)}${r.check ? '<span class="badge chk">Re-run</span>' : ""}${r.verified && !r.check ? '<span class="badge ok">Verified</span>' : ""}</td>
      <td class="who">${esc(r.worker)}</td>
      <td class="hw">${hw(r.gpu)}</td>
      <td class="num score${r.score < 0 ? " neg" : ""}">${r.score.toFixed(3)}</td>
      <td class="num">${r.secs < 120 ? r.secs.toFixed(0) + " s" : (r.secs / 60).toFixed(1) + " min"}</td>
      <td>${ago(r.ago)}</td></tr>`).join("");
  }

  let lastBoard = null, coordinatorOff = false;
  function leaders(b) {
    lastBoard = b;
    const tb = $("leaders").tBodies[0], sn = $("season");
    if (sn && b.season && b.since) {
      sn.textContent = `Counted since the model was last updated (update ${b.season}, ${new Date(b.since * 1000).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}). The list starts over with each update.`;
      sn.hidden = false;
    }
    if (!b.workers.length) { tb.innerHTML = '<tr><td colspan="4" class="empty">Nobody has given time since the last model update yet.</td></tr>'; return; }
    const list = b.workers.slice().sort((x, y) => y.hours - x.hours);
    tb.innerHTML = list.map((w) => `<tr>
      <td class="who">${esc(w.name)}${w.online ? '<span class="badge on">Online</span>' : ""}${w.verified ? '<span class="badge chk">Checked</span>' : ""}</td>
      <td class="hw">${hw(w.gpu)}</td>
      <td class="num">${fmt.format(w.jobs)}</td>
      <td class="num">${w.hours.toFixed(1)}</td></tr>`).join("");
  }


  /* ---------- progress chart ---------- */
  function chart(p) {
    const svg = $("chart"), pts = p.points;
    if (!svg) return;
    const W = 1000, H = 320, L = 52, R = 20, T = 16, B = 38;
    if (!pts.length) {
      svg.innerHTML = `<text x="${W / 2}" y="${H / 2}" text-anchor="middle">The chart fills in as runs come back.</text>`;
      return;
    }
    const n = Math.max(pts[pts.length - 1][0], 10);
    const lo = Math.max(-1, Math.min(0, ...pts.map((q) => q[1])));
    const hi = 1;
    const X = (i) => L + ((i - 1) / Math.max(1, n - 1)) * (W - L - R);
    const Y = (v) => T + ((hi - Math.max(lo, v)) / (hi - lo)) * (H - T - B);
    let g = "";
    for (let v = Math.ceil(lo * 4) / 4; v <= hi + 1e-9; v += 0.25) {
      g += `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="${v === 0 ? "#9FB0BF" : "#E3E9EE"}"/>`;
      g += `<text x="${L - 10}" y="${Y(v) + 4}" text-anchor="end">${v.toFixed(2)}</text>`;
    }
    g += `<text x="${L}" y="${H - 10}">Run 1</text><text x="${W - R}" y="${H - 10}" text-anchor="end">Run ${fmt.format(n)}</text>`;
    g += pts.map((q) => `<circle cx="${X(q[0]).toFixed(1)}" cy="${Y(q[1]).toFixed(1)}" r="2.6" fill="#9FB0BF" fill-opacity=".7"/>`).join("");
    let d = "";
    pts.forEach((q, i) => { d += (i ? `H${X(q[0]).toFixed(1)}V` : `M${X(q[0]).toFixed(1)},`) + Y(q[2]).toFixed(1); });
    g += `<path d="${d}" fill="none" stroke="#1F4BFF" stroke-width="2.5"/>`;
    const last = pts[pts.length - 1];
    g += `<circle cx="${X(last[0])}" cy="${Y(last[2])}" r="5" fill="#1F4BFF"/>`;
    g += `<text x="${Math.min(X(last[0]), W - R - 4)}" y="${Y(last[2]) - 12}" text-anchor="end" style="fill:#0F1B2A;font-weight:650">Best so far ${last[2].toFixed(3)}</text>`;
    svg.innerHTML = g;
    honest(p, pts.length);
  }
  // What the best score really means: checked on counties it wasn't picked on, signal by signal, in words.
  const STRENGTH = (r) => (r == null ? "–" : r >= 0.7 ? "strong" : r >= 0.5 ? "good" : r >= 0.3 ? "moderate" : r >= 0.1 ? "weak" : "none");
  const PART = { assault: "Assaults", distress: "Distress", disconnect: "Loneliness", leaving: "Moving away" };
  function honest(p, runs) {
    const el = $("honest"), b = p.best;
    if (!el || !b) { if (el) el.hidden = true; return; }
    el.hidden = false;
    el.innerHTML = `<p><b>${b.held_out >= 0.75 ? "Goal reached." : b.held_out < 0.1 ? "No real match yet." : `A ${STRENGTH(b.held_out)} match so far, short of the goal.`}</b> The best run scores ${b.fit.toFixed(2)} on the counties it was picked on, and ${b.held_out.toFixed(2)} on the other ${b.counties} counties it never saw, which is the fairer number. `
      + `It was picked out of ${fmt.format(runs)} runs; the search tries about 3,000, and the goal is 0.75.</p>`
      + `<ul>${Object.entries(b.parts).map(([k, v]) => `<li><span>${esc(PART[k] || k)}</span><b class="${v < 0.3 ? "weak" : ""}">${v.toFixed(2)}</b><i>${STRENGTH(v)}</i></li>`).join("")}</ul>`;
  }

  // How far the simulated happiness is from real surveys, in points, next to the error of just guessing the average
  function happyCheck(g) {
    const pts = Object.values(g.nations || {}).filter((n) => n.survey != null && n.happiness != null).map((n) => [n.happiness, n.survey]);
    if (pts.length < 20) return "";
    const avg = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    const err = pts.reduce((a, p) => a + Math.abs(p[0] - p[1]), 0) / pts.length, guess = pts.reduce((a, p) => a + Math.abs(avg - p[1]), 0) / pts.length;
    const rank = (a) => { const r = []; a.map((v, i) => [v, i]).sort((x, y) => x[0] - y[0]).forEach(([, i], k) => (r[i] = k)); return r; };
    const rx = rank(pts.map((p) => p[0])), ry = rank(pts.map((p) => p[1])), n = pts.length;
    const rho = 1 - (6 * rx.reduce((a, v, i) => a + (v - ry[i]) ** 2, 0)) / (n * (n * n - 1));
    const mf = g.mig_fit, mig = mf && mf.rank != null ? ` Migration: in the ${mf.n} countries people really leave, the simulation ranks how many leave in a similar order to the World Bank's figures (rank match ${mf.rank.toFixed(2)} out of 1).` : "";
    // the numbers are the simulation's own (no ruler from the surveys), so only the order is compared
    return ` Against real life-satisfaction surveys from the start in ${n} countries, the simulation ranks countries in a similar order (rank match ${rho.toFixed(2)} out of 1). Each country's real survey score is its anchor; from there the simulation runs hands-off.` + mig;
  }

  let worldKey = null;
  function worldPanel(g) {
    const box = $("worldNews");
    if (!g || !g.date) { box.hidden = true; return; }
    box.hidden = false;
    $("worldDate").textContent = g.version ? `${g.date} · version ${g.version}` : g.date;
    const yr = (String(g.date).match(/\d{4}/) || [])[0], yb = $("worldYear");
    if (yb && yr) { yb.textContent = yr; yb.setAttribute("aria-label", `The simulated world is in ${yr}`); yb.hidden = false; }
    const nat = Object.keys(g.nations).length;
    const fit = happyCheck(g);
    $("worldStats").innerHTML = `${nat ? fmt.format(nat) + " countries" : "Every country"} and ${big(g.people)} people, simulated as ${fmt.format(g.simulated_detail || g.simulated)}${g.simulated_detail > g.simulated ? " with all the detail volunteers added" : ` (one for every ${fmt.format(g.scale)})`}. `
      + (g.happiness ? `Average happiness ${g.happiness.toFixed(1)} out of 10. ` : "")
      + `${plural(g.conflicts || 0, "armed conflict", "armed conflicts")} under way.` + fit;
    const lv = (g.levels || []).filter((l) => l.nations > 0 && l.name !== "Low");
    if (lv.length) $("worldStats").innerHTML += ` Detail last month: ` + lv.reverse().map((l) => `${l.name} for ${plural(l.nations, "country", "countries")}`).join(", ")
      + `, Low for the rest.`;
    $("worldEvents").innerHTML = g.events.length ? g.events.slice(0, 8).map((e) => `<li><span>${esc(e[0])} · ${esc(e[2].toLowerCase())}</span>${esc(e[3])}</li>`).join("")
      : "<li>The first month is still being simulated. Headlines appear as soon as volunteers finish it.</li>";
  }
  async function tick() {
    try {
      const [s, g] = await Promise.all([api("stats"), api("globe").catch(() => ({ date: null }))]);
      // an old copy (kept somewhere along the way while the coordinator is off) is the same as no answer
      if (!s.server_time || Date.now() / 1000 - s.server_time > 120) throw new Error("stale");
      coordinatorOff = false;
      liveLine(s); recent(s); worldPanel(g);
      if (g && g.date && Object.keys(g.nations).length && g.epoch !== worldKey) {
        worldKey = g.epoch; lastWorld = g; if (globe) globe.setWorld(g);
      }
      const cap = $("globeCap");
      if (cap) cap.textContent = g && g.date ? `${g.date}${g.version ? " (version " + g.version + ")" : ""}. Drag to turn it; point at a country, or keep zooming in, all the way down to its people and traffic. Close up, right-drag (or two fingers) to tilt and see the mountains rise. Day and night are as they are right now, from the real sun; on the night side, the warm glow is real light pollution seen from space; the dots show where people live, coloured by how happy the simulated people are, out of 10, as the simulation works it out (red up to 5, orange at 6, yellow at 7, light green at 8, green at 9, blue at 10, blending in between); white dots are flights, amber are ships.` : g && g.warming ? `A new world is warming up: its simulated people are settling into their countries before day one (month ${g.warming[0] + 1} of ${g.warming[1]}). Nothing happens in the world until then.` : "The world starts when the first volunteer connects.";
    } catch (e) {
      $("liveLine").innerHTML = `<span class="live-dot off"></span>The coordinator isn't answering right now. This page will keep trying.`;
      // with the coordinator off, no one is online: don't keep showing the last list's Online badges
      coordinatorOff = true;
      if (lastBoard) leaders({ ...lastBoard, workers: lastBoard.workers.map((w) => ({ ...w, online: false })) });
    }
  }
  async function slow() {
    try {
      const [p, b] = await Promise.all([api("progress"), api("leaderboard")]); chart(p);
      leaders(coordinatorOff ? { ...b, workers: b.workers.map((w) => ({ ...w, online: false })) } : b);
    } catch (e) {}
  }

  let globe = null, lastWorld = null;
  import("/globe.js").then((m) => { globe = m.mountGlobe(document.getElementById("globe")); if (lastWorld) globe.setWorld(lastWorld); }).catch((e) => console.warn("globe", e));
  tick();
  slow();
  setInterval(tick, 8000);
  setInterval(slow, 30000);
})();
