// Personal scenarios: an experimental sandbox. The visitor sets up events; the whole world then runs in a
// Web Worker on this device with those events in it, and the page shows how it changed from where it began.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const small = matchMedia("(pointer: coarse)").matches || Math.min(screen.width, screen.height) < 700;
  const BUDGET = small ? 50000 : 150000;          // simulated people on this device

  // ------------------------------------------------------------ what each kind of event does to people's days
  // p: pressures (stress, irr = irritation, leave = urge to emigrate, kind = rudeness); f: conditions (pov, dens, unemp, ineq, young, net)
  // nb: what spills over to neighbouring countries; calm: ends the fighting and unrest already going on.
  const TYPES = {
    war:       { label: "War", hint: "Fighting in these countries; refugees strain their neighbours.", p: { stress: 0.35, irr: 0.8, leave: 2.0, kind: 0.25 }, nb: { stress: 0.04 } },
    unrest:    { label: "Mass protests", hint: "Streets full of angry crowds.", p: { stress: 0.05, irr: 0.6, kind: 0.05 } },
    crackdown: { label: "A crackdown", hint: "Curfews, arrests and fear.", p: { stress: 0.1, irr: 0.3 } },
    coup:      { label: "A coup", hint: "The government is overthrown.", p: { stress: 0.12, leave: 0.5 } },
    sanctions: { label: "Sanctions", hint: "Shortages and lost jobs.", p: { stress: 0.05, leave: 0.3 }, f: { unemp: 0.1 } },
    tradewar:  { label: "A trade war", hint: "Tariffs push prices up and some jobs away.", p: { stress: 0.03 }, f: { unemp: 0.05 } },
    prices:    { label: "Prices shoot up", hint: "Inflation squeezes everyone's budget.", p: { stress: 0.08 } },
    recession: { label: "A recession", hint: "Jobs disappear and more people fall into poverty.", p: { stress: 0.05 }, f: { unemp: 0.35, pov: 0.1 } },
    pandemic:  { label: "A pandemic", hint: "People stay home, see fewer others, and some lose work.", p: { stress: 0.05, leave: -0.3 }, f: { dens: -0.4, unemp: 0.15 } },
    disaster:  { label: "A natural disaster", hint: "Homes lost, families displaced.", p: { stress: 0.18, leave: 0.6 }, f: { pov: 0.15 } },
    robots:    { label: "Hacked robots turn on people", hint: "Machines in homes and streets become a danger: a national emergency.", p: { stress: 0.3, irr: 0.5, leave: 0.9, kind: 0.15 }, nb: { stress: 0.03 } },
    cash:      { label: "Cash support for the poorest", hint: "Fewer people in poverty.", p: { stress: -0.04 }, f: { pov: -0.3 } },
    ubi:       { label: "Basic income for everyone", hint: "Every adult gets a regular payment, rich or poor: less money worry for everyone, a little less poverty.", p: { stress: -0.06 }, f: { pov: -0.2 } },
    wealthtax: { label: "A tax on the very rich", hint: "Billionaires and the richest pay much more: inequality narrows.", f: { ineq: -0.25 } },
    jobs:      { label: "A jobs boom", hint: "Work for anyone who wants it.", f: { unemp: -0.35 } },
    peace:     { label: "Peace and calm", hint: "Wars and unrest already going on there end.", calm: true, p: { stress: -0.03 } },
    connect:   { label: "Stronger communities", hint: "People know their neighbours and are kinder to strangers.", p: { kind: -0.1 }, f: { net: 0.3 } },
  };
  const STRENGTH = { mild: 0.5, serious: 1, severe: 1.7 };
  // an event described in the visitor's own words (the sandbox, agent.js): its own name and lever settings
  const kindOf = (e) => (e.type === "custom" && e.custom ? e.custom : TYPES[e.type]) || { label: "Unknown event", hint: "" };
  const LEVER_WORDS = { stress: "stress", irr: "irritation", leave: "urge to emigrate", kind: "rudeness", pov: "poverty", unemp: "unemployment",
                        ineq: "inequality", dens: "crowding", net: "connection", young: "young adults" };
  function leverText(k) {
    const parts = [];
    for (const src of [k.p || {}, k.f || {}]) for (const [x, v] of Object.entries(src)) if (v) parts.push(`${LEVER_WORDS[x] || x} ${v > 0 ? "+" : "−"}${Math.abs(v)}`);
    if (k.calm) parts.push("ends fighting already going on");
    if (k.nb && k.nb.stress) parts.push(`neighbours' stress +${k.nb.stress}`);
    return parts.join(", ");
  }
  const REGIONS = ["Africa", "Americas", "Asia", "Europe", "Oceania"];

  let base = null, live = null, events = [], worker = null, running = false;
  let res = null;     // {months: [{month, scenario}], start, fit}

  // ------------------------------------------------------------ the form
  const byCode = () => new Map(base.nations.map((n) => [n.c, n]));
  function newEvent(type = "pandemic", where = "all", countries = [], strength = "serious", start = 2, months = 6) {
    return { type, where, countries, strength, start, months };
  }
  function whereCodes(e) {
    if (e.where === "all") return base.nations.map((n) => n.c);
    if (REGIONS.includes(e.where)) return base.nations.filter((n) => n.region === e.where).map((n) => n.c);
    return e.countries;
  }
  function render() {
    const ol = $("events");
    if (!events.length) { ol.innerHTML = `<li class="sc-empty">No events yet: your world will simply carry on. Add one, or start from an example.</li>`; estimate(); return; }
    const opts = (o, v) => Object.entries(o).map(([k, t]) => `<option value="${k}"${k === v ? " selected" : ""}>${esc(t)}</option>`).join("");
    const N = byCode();
    ol.innerHTML = events.map((e, i) => `<li class="sc-ev" data-i="${i}">
      <div class="sc-row">
        <label>What happens<select data-k="type">${opts({ ...(e.type === "custom" && e.custom ? { custom: e.custom.label } : {}), ...Object.fromEntries(Object.entries(TYPES).map(([k, t]) => [k, t.label])) }, e.type)}</select></label>
        <label>Where<select data-k="where">${opts({ all: "Everywhere", ...Object.fromEntries(REGIONS.map((r) => [r, r])), pick: "Countries I choose" }, e.where)}</select></label>
        <label>How hard<select data-k="strength">${opts({ mild: "Mild", serious: "Serious", severe: "Severe" }, e.strength)}</select></label>
        <label>Starts<select data-k="start">${Array.from({ length: 12 }, (_, m) => `<option value="${m + 1}"${m + 1 === e.start ? " selected" : ""}>Month ${m + 1}</option>`).join("")}</select></label>
        <label>Lasts<select data-k="months">${[1, 2, 3, 6, 12, 24, 60].map((m) => `<option value="${m}"${m === e.months ? " selected" : ""}>${m < 12 ? `${m} month${m > 1 ? "s" : ""}` : `${m / 12} year${m > 12 ? "s" : ""}`}</option>`).join("")}</select></label>
        <button type="button" class="sc-del" data-del aria-label="Remove this event">Remove</button>
      </div>
      <p class="sc-hint">${esc(kindOf(e).hint)}${e.type === "custom" && e.custom ? `<br><span class="sc-levers">In the model: ${esc(leverText(e.custom))}</span>` : ""}</p>
      ${e.where === "pick" ? `<div class="sc-pick">
        <ul class="sc-chips">${e.countries.map((c) => `<li><span>${esc(N.get(c) ? N.get(c).name : c)}</span><button type="button" data-rm="${c}" aria-label="Remove ${esc(N.get(c) ? N.get(c).name : c)}">×</button></li>`).join("")}</ul>
        <label class="sc-addc"><span class="sr">Add a country</span><input list="countryList" placeholder="Type a country and press Enter" data-addc></label>
      </div>` : ""}
    </li>`).join("");
    estimate();
  }
  function onEvent(ev) {
    const li = ev.target.closest(".sc-ev"); if (!li) return;
    const e = events[Number(li.dataset.i)];
    const k = ev.target.dataset.k;
    if (k && ev.type === "change") { e[k] = ["start", "months"].includes(k) ? Number(ev.target.value) : ev.target.value; render(); return; }
    if (ev.type === "click" && ev.target.hasAttribute("data-del")) { events.splice(Number(li.dataset.i), 1); render(); return; }
    if (ev.type === "click" && ev.target.dataset.rm) { e.countries = e.countries.filter((c) => c !== ev.target.dataset.rm); render(); return; }
    if (ev.target.hasAttribute("data-addc") && (ev.type === "change" || (ev.type === "keydown" && ev.key === "Enter"))) {
      ev.preventDefault();
      const v = ev.target.value.trim().toLowerCase();
      const n = base.nations.find((x) => x.name.toLowerCase() === v) || base.nations.find((x) => x.name.toLowerCase().startsWith(v));
      if (n && !e.countries.includes(n.c)) { e.countries.push(n.c); render(); li.parentNode.children[Number(li.dataset.i)].querySelector("[data-addc]").focus(); }
    }
  }
  const PRESETS = {
    pandemic: () => [newEvent("pandemic", "all", [], "serious", 2, 12), newEvent("recession", "all", [], "mild", 4, 12)],
    war: () => [newEvent("war", "pick", codes(["Russia", "Ukraine"]), "severe", 2, 24), newEvent("prices", "Europe", [], "serious", 3, 12)],
    recession: () => [newEvent("recession", "all", [], "serious", 2, 18), newEvent("prices", "all", [], "mild", 2, 12)],
    robots: () => [newEvent("robots", "pick", codes(["United States", "Japan", "South Korea", "China"]), "serious", 2, 3), newEvent("crackdown", "pick", codes(["United States"]), "mild", 2, 6)],
    kind: () => [newEvent("peace", "all", [], "serious", 1, 60), newEvent("cash", "all", [], "serious", 2, 60), newEvent("connect", "all", [], "serious", 2, 60)],
  };
  function listNames(cs) {
    const N = byCode(), n = cs.map((c) => (N.get(c) || {}).name || c);
    if (!n.length) return "nowhere yet";
    return "in " + (n.length <= 3 ? n.join(n.length === 2 ? " and " : ", ") : `${n.slice(0, 3).join(", ")} and ${n.length - 3} more`);
  }
  function codes(names) { return names.map((nm) => (base.nations.find((n) => n.name === nm) || {}).c).filter(Boolean); }

  function nationsFor() {
    const tot = base.nations.reduce((a, n) => a + n.pop, 0);
    const G = (live && live.nations) || {};
    return base.nations.map((n) => {
      const g = G[n.num] || {}, conflict = g.conflict != null ? g.conflict : n.conflict, protests = g.protests != null ? g.protests : n.protests;
      const p = { stress: 0, irr: 0, leave: 0, kind: 0 };
      if (protests) { p.stress += 0.05; p.irr += 0.6; p.kind += 0.05; }
      if (conflict) { p.stress += 0.35; p.irr += 0.8; p.leave += 2.0; p.kind += 0.25; }
      return { c: n.c, agents: Math.max(60, Math.round((n.pop / tot) * BUDGET)), feat: n.feat, base: p, b: n.b };
    });
  }
  function estimate() {
    const months = Number($("years").value) * 12 + 2;
    const secs = months * (small ? 1.1 : 2.3);
    $("est").textContent = `About ${secs < 90 ? Math.round(secs / 10) * 10 + " seconds" : Math.round(secs / 60) + " minutes"} on a typical ${small ? "phone" : "computer"}. Keep this page open while it runs.`;
  }

  // ------------------------------------------------------------ running it
  function run() {
    if (running) return;
    const yrs = Number($("years").value), months = yrs * 12;
    const effects = Object.fromEntries(Object.entries(TYPES).map(([k, t]) => [k, { p: t.p, f: t.f, nb: t.nb, calm: t.calm }]));
    const ev = events.map((e, i) => {
      let type = e.type;
      if (e.type === "custom" && e.custom) { type = "custom" + i; effects[type] = { p: e.custom.p, f: e.custom.f, nb: e.custom.nb, calm: e.custom.calm }; }
      return { type, where: whereCodes(e), strength: STRENGTH[e.strength], start: e.start, months: e.months };
    }).filter((e) => e.where.length && effects[e.type]);
    res = { months: [], fit: null, yrs, events: JSON.parse(JSON.stringify(events)) };
    location.hash = "s=" + encode();
    worker && worker.terminate();
    worker = new Worker("/scenario/runner.js");
    running = true; $("run").disabled = true; $("stop").hidden = false; $("out").hidden = false;
    $("headline").textContent = "Running your world…"; $("subline").textContent = "";
    $("table").querySelector("tbody").innerHTML = "";
    const total = months + 1;
    worker.onmessage = (m) => {
      const d = m.data;
      if (d.error) { finish(); $("headline").textContent = "That didn't run: " + d.error; return; }
      if (d.done) { finish(); draw(true); return; }
      if (d.progress != null) {
        $("bar").style.width = Math.round(((d.month + d.progress) / total) * 100) + "%";
        $("progress").textContent = d.month === 0 ? "Settling everyone into ordinary life…" : `Month ${d.month} of ${months}`;
        return;
      }
      if (d.scenario) {
        if (d.month === 0) { res.fit = fitFrom(d.scenario); res.start = d.scenario; return; }
        res.months.push(d);
        draw(false);
      }
    };
    worker.postMessage({ nations: nationsFor(), theta: base.theta, months, events: ev, effects, seed: 1 + Math.floor(Math.random() * 1e6) });
  }
  function finish() { running = false; $("run").disabled = false; $("stop").hidden = true; $("bar").style.width = "100%"; $("progress").textContent = ""; }
  $("stop").addEventListener("click", () => { if (worker) worker.postMessage({ stop: true }); });

  // the simulation's happiness, lined up with real life-satisfaction surveys (as the shared world does)
  function fitFrom(nat) {
    const G = (live && live.nations) || {}, pts = [];
    for (const n of base.nations) {
      const s = G[n.num] && G[n.num].survey, r = nat[n.c];
      if (s != null && r) pts.push([r.happy, s, Math.sqrt(n.pop)]);
    }
    if (pts.length < 10) return { a: 0, b: 1 };
    const W = pts.reduce((a, p) => a + p[2], 0), mx = pts.reduce((a, p) => a + p[0] * p[2], 0) / W, my = pts.reduce((a, p) => a + p[1] * p[2], 0) / W;
    let sxy = 0, sxx = 0; for (const [x, y, w] of pts) { sxy += w * (x - mx) * (y - my); sxx += w * (x - mx) ** 2; }
    const b = Math.max(0.3, Math.min(3, sxx > 0 ? sxy / sxx : 1));
    return { a: my - b * mx, b };
  }
  // the simulation's own numbers, as in the shared world (no ruler from the surveys)
  const H = (raw) => Math.max(0, Math.min(10, raw));
  function worldHappy(nat) {
    let s = 0, w = 0;
    for (const n of base.nations) { const r = nat[n.c]; if (r) { s += H(r.happy) * n.pop; w += n.pop; } }
    return w ? s / w : 0;
  }

  // ------------------------------------------------------------ results
  const nf = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, minimumFractionDigits: 2 });
  const sgn = (x) => (x > 0 ? "+" : x < 0 ? "−" : "") + nf.format(Math.abs(x));
  // ------------------------------------------------------------ the globe: your world, month by month
  // The same 3D globe as the shared world, but its lights take their colour from this scenario's month.
  let globe = null, globeP = null, shown = -1, playT = 0, busy = false;
  const conflictAt = (m) => {                                    // who is at war in month m (peace ends fighting already going on)
    const war = new Set(), calm = new Set();
    for (const e of res.events || []) {
      if (m < e.start || m >= e.start + e.months) continue;
      let cs = []; try { cs = e.where ? whereCodes(e) : []; } catch (x) {}
      for (const c of cs) (e.type === "war" ? war : e.type === "peace" ? calm : new Set()).add(c);
    }
    return { war, calm };
  };
  function worldAt(m) {
    const row = m === 0 ? res.start : (res.months.find((x) => x.month === m) || {}).scenario;
    if (!row) return null;
    const G = (live && live.nations) || {}, { war, calm } = conflictAt(m), out = {};
    for (const n of base.nations) {
      const r = row[n.c], g = G[n.num] || { name: n.name };
      if (!r) continue;
      const atWar = war.has(n.c) || (!!g.conflict && !calm.has(n.c));
      out[n.num] = Object.assign({}, g, { happiness: H(r.happy), conflict: atWar, conflict_level: war.has(n.c) ? 2 : g.conflict_level, survey: null });
    }
    return { nations: out };
  }
  async function showMonth(m) {
    if (!globe || busy) return;
    const g = worldAt(m); if (!g) return;
    busy = true; shown = m;
    try { await globe.setWorld(g, { quick: true }); } finally { busy = false; }
    $("monthOut").textContent = m === 0 ? "Start" : `Month ${m}` + (m > 12 ? ` · year ${Math.ceil(m / 12)}` : "");
  }
  function watchUpdate(final) {
    const sl = $("monthSlider"); if (!sl || !res.start) return;
    const max = res.months.length ? res.months[res.months.length - 1].month : 0;
    const follow = Number(sl.value) === Number(sl.max);          // at the latest month: keep following while it runs
    sl.max = String(max);
    if (follow) sl.value = String(max);
    if (!globeP) globeP = import("/globe.js").then((mod) => { globe = mod.mountGlobe($("globe")); showMonth(Number(sl.value)); })
                                            .catch((e) => console.warn("globe", e));
    else if (follow && Number(sl.value) !== shown) showMonth(Number(sl.value));
  }
  $("monthSlider").addEventListener("input", (e) => { stopPlay(); showMonth(Number(e.target.value)); });
  function stopPlay() { if (playT) { clearInterval(playT); playT = 0; $("playBtn").textContent = "Play"; $("playBtn").setAttribute("aria-pressed", "false"); } }
  $("playBtn").addEventListener("click", () => {
    if (playT) return stopPlay();
    const sl = $("monthSlider");
    if (Number(sl.value) >= Number(sl.max)) sl.value = "0";
    $("playBtn").textContent = "Pause"; $("playBtn").setAttribute("aria-pressed", "true");
    playT = setInterval(() => {
      if (busy) return;
      const next = Number(sl.value) + 1;
      if (next > Number(sl.max)) return stopPlay();
      sl.value = String(next); showMonth(next);
    }, 700);
  });

  function draw(final) {
    const last = res.months[res.months.length - 1]; if (!last || !res.start) return;
    watchUpdate(final);
    const w0 = worldHappy(res.start), w1 = worldHappy(last.scenario), dw = w1 - w0;
    const yrsDone = (last.month / 12);
    const when = last.month % 12 === 0 ? `${yrsDone} year${yrsDone > 1 ? "s" : ""}` : `${last.month} months`;
    $("headline").textContent = Math.abs(dw) < 0.02
      ? `After ${when}, the world is about as happy as when it began: ${nf.format(w1)} out of 10.`
      : `After ${when}, world happiness has ${dw < 0 ? "fallen" : "risen"} from ${nf.format(w0)} to ${nf.format(w1)} out of 10.`;
    const rows = base.nations.map((n) => {
      const a = res.start[n.c], b = last.scenario[n.c];
      return a && b ? { n, hn: H(a.happy), hs: H(b.happy), d: H(b.happy) - H(a.happy), ln: a.leave, ls: b.leave } : null;
    }).filter(Boolean);
    const worse = rows.filter((r) => r.d < -0.05).length, better = rows.filter((r) => r.d > 0.05).length;
    $("subline").textContent = (final ? "" : "Still running. ") + `Since the start, ${worse} countr${worse === 1 ? "y has" : "ies have"} grown noticeably less happy and ${better} happier.`;
    rows.sort((x, y) => Math.abs(y.d) - Math.abs(x.d));
    $("table").querySelector("tbody").innerHTML = rows.slice(0, 15).map((r) => `<tr><th scope="row">${esc(r.n.name)}</th><td class="num">${nf.format(r.hn)}</td><td class="num">${nf.format(r.hs)}</td>`
      + `<td class="num ${r.d < 0 ? "down" : r.d > 0 ? "up" : ""}">${sgn(r.d)}</td><td class="num">${Math.round(r.ln)} → ${Math.round(r.ls)}</td></tr>`).join("");
    chart(); map(rows);
    if (final) story(); else $("story").hidden = true;
  }

  // ------------------------------------------------------------ the write-up: what happened, in plain words
  function story() {
    const ms = res.months; if (!ms.length || !res.start) return;
    const N = new Map(base.nations.map((n) => [n.c, n]));
    const hAt = (row, c) => (row && row[c] ? H(row[c].happy) : null);
    const wAt = (row, cs) => { let s = 0, w = 0; for (const c of cs) { const n = N.get(c), h = hAt(row, c); if (n && h != null) { s += h * n.pop; w += n.pop; } } return w ? s / w : null; };
    const leaveAt = (row, cs) => { let s = 0, w = 0; for (const c of cs) { const n = N.get(c); if (n && row && row[c]) { s += row[c].leave * n.pop; w += n.pop; } } return w ? s / w : null; };
    const rowAt = (m) => (m <= 0 ? res.start : (ms.find((x) => x.month === m) || ms[ms.length - 1]).scenario);
    const all = base.nations.map((n) => n.c), end = ms[ms.length - 1], last = end.month;
    const f2 = (x) => nf.format(x), pts = (x) => `${x < 0 ? "down" : "up"} ${f2(Math.abs(x))} points`;
    const mWord = (m) => m <= 0 ? "the start" : m <= 12 ? `month ${m}` : `month ${m} (year ${Math.ceil(m / 12)})`;
    const list = (a) => a.length <= 1 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1];
    const names = (cs, k = 4) => { const nm = cs.map((c) => (N.get(c) || {}).name).filter(Boolean); return nm.length > k ? `${list(nm.slice(0, k))} and ${nm.length - k} more` : list(nm); };
    const P = [];
    const h = (t) => P.push(`<h4>${esc(t)}</h4>`), p = (t) => P.push(`<p>${t}</p>`);

    // what was set up
    const evs = (res.events || []).map((e) => {
      let cs = []; try { cs = e.where ? whereCodes(e) || [] : []; } catch (x) {}
      return Object.assign({}, e, { cs, label: kindOf(e).label });
    });
    h("The setup");
    if (!evs.length) p(`Nothing was changed: this was ${last} months of ordinary life, a baseline to compare other scenarios against.`);
    else p(`You ran ${last} months with ${evs.length} event${evs.length > 1 ? "s" : ""}. `
      + evs.map((e) => `<b>${esc(e.label)}</b>${e.strength && typeof e.strength === "string" ? ` (${esc(e.strength)})` : ""} ${e.cs.length ? (e.where === "all" ? "everywhere" : `in ${esc(names(e.cs))}`) : ""}, from ${mWord(e.start)} for ${e.months < 12 ? `${e.months} month${e.months > 1 ? "s" : ""}` : `${e.months / 12} year${e.months > 12 ? "s" : ""}`}`).join("; ") + ".");

    // the world's arc
    const series = ms.map((x) => [x.month, worldHappy(x.scenario)]), w0 = worldHappy(res.start), w1 = series[series.length - 1][1];
    const lo = series.reduce((a, b) => (b[1] < a[1] ? b : a)), hi = series.reduce((a, b) => (b[1] > a[1] ? b : a));
    h("The world as a whole");
    let arc = `The world began at ${f2(w0)} out of 10 and ended at ${f2(w1)} (${Math.abs(w1 - w0) < 0.02 ? "about where it started" : pts(w1 - w0)}). `;
    if (w0 - lo[1] > 0.03) arc += `Its lowest point came in ${mWord(lo[0])}, at ${f2(lo[1])}${lo[0] < last ? `, and by the end it had ${w1 - lo[1] > 0.03 ? `climbed back ${f2(w1 - lo[1])} points` : "barely recovered"}` : ", the very last month: it was still falling when the run ended"}. `;
    if (hi[1] - w0 > 0.03) arc += `Its best month was ${mWord(hi[0])}, at ${f2(hi[1])}. `;
    const l0 = leaveAt(res.start, all), l1 = leaveAt(end.scenario, all);
    if (l0 != null && l1 != null) arc += Math.abs(l1 - l0) < 0.3 ? `Across the world, the number of people wanting to leave their country hardly moved (about ${Math.round(l1)} per 1,000 a year).`
      : `Across the world, people wanting to leave their country went from about ${Math.round(l0)} to ${Math.round(l1)} per 1,000 a year.`;
    p(arc);

    // each event
    for (const e of evs) {
      if (!e.cs.length) continue;
      const endM = Math.min(last, e.start + e.months - 1), before = rowAt(e.start - 1), during = rowAt(endM);
      const a = wAt(before, e.cs), b = wAt(during, e.cs), z = wAt(end.scenario, e.cs);
      if (a == null || b == null) continue;
      h(`${e.label}${e.where === "all" ? ", everywhere" : ` in ${names(e.cs, 3)}`}`);
      let t = `Where it struck, happiness went from ${f2(a)} just before it began to ${f2(b)} by ${endM >= last ? "the end of the run" : `the time it ended (${mWord(endM)})`}: ${Math.abs(b - a) < 0.02 ? "almost no change" : pts(b - a)}. `;
      const ch = e.cs.map((c) => [c, (hAt(during, c) ?? 0) - (hAt(before, c) ?? 0)]).filter((x) => N.get(x[0])).sort((x, y) => x[1] - y[1]);
      if (ch.length > 1) {
        const worst = ch[0], best = ch[ch.length - 1];
        t += worst[1] < 0 ? `${esc(N.get(worst[0]).name)} was hit hardest (${pts(worst[1])}). ` : "";
        if (best[1] - worst[1] > 0.1) t += `${esc(N.get(best[0]).name)} ${best[1] < 0 ? "came through best" : "did best"} (${pts(best[1])}). `;
      }
      const la = leaveAt(before, e.cs), lb = leaveAt(during, e.cs);
      if (la != null && lb != null && Math.abs(lb - la) >= 0.5) t += `People wanting to leave there went from about ${Math.round(la)} to ${Math.round(lb)} per 1,000 a year. `;
      // spillover onto neighbours that weren't part of it
      const nb = [...new Set(e.cs.flatMap((c) => (N.get(c) || {}).b || []))].filter((c) => !e.cs.includes(c) && N.get(c));
      if (nb.length && e.where !== "all") {
        const na = wAt(before, nb), nbb = wAt(during, nb);
        if (na != null && nbb != null) t += Math.abs(nbb - na) < 0.02 ? `Neighbouring countries (${esc(names(nb, 3))}) were barely touched. ` : `Their neighbours (${esc(names(nb, 3))}) moved too: ${pts(nbb - na)}. `;
      }
      if (endM < last && z != null) t += Math.abs(z - b) < 0.02 ? `After it ended, nothing much changed by the end of the run (${f2(z)}).` : z > b ? `Once it was over, they recovered to ${f2(z)} by the end.` : `Even after it ended, they kept sliding, to ${f2(z)} by the end.`;
      p(t);
    }

    // regions
    h("Region by region");
    const regs = REGIONS.map((r) => { const cs = base.nations.filter((n) => n.region === r).map((n) => n.c); return [r, wAt(res.start, cs), wAt(end.scenario, cs)]; })
      .filter((x) => x[1] != null && x[2] != null).sort((x, y) => (x[2] - x[1]) - (y[2] - y[1]));
    p(regs.map(([r, a, b]) => `${r}: ${f2(a)} to ${f2(b)} (${Math.abs(b - a) < 0.02 ? "steady" : pts(b - a)})`).join(". ") + ".");

    // countries
    const rows = base.nations.map((n) => { const a = hAt(res.start, n.c), b = hAt(end.scenario, n.c); return a != null && b != null ? [n, b - a, a, b] : null; }).filter(Boolean);
    const down = rows.filter((r) => r[1] < -0.05).sort((x, y) => x[1] - y[1]).slice(0, 5), up = rows.filter((r) => r[1] > 0.05).sort((x, y) => y[1] - x[1]).slice(0, 5);
    h("The countries that changed most");
    p((down.length ? `Lost the most happiness: ${down.map(([n, d, a, b]) => `${esc(n.name)} (${f2(a)} to ${f2(b)})`).join(", ")}. ` : "No country lost much happiness. ")
      + (up.length ? `Gained the most: ${up.map(([n, d, a, b]) => `${esc(n.name)} (${f2(a)} to ${f2(b)})`).join(", ")}.` : "No country gained much."));
    const lv = base.nations.map((n) => (res.start[n.c] && end.scenario[n.c] ? [n, end.scenario[n.c].leave - res.start[n.c].leave] : null)).filter(Boolean).sort((x, y) => y[1] - x[1]).filter((x) => x[1] >= 1).slice(0, 5);
    if (lv.length) p(`Where the urge to leave rose most: ${lv.map(([n, d]) => `${esc(n.name)} (+${Math.round(d)} per 1,000 a year)`).join(", ")}.`);

    // what it can and can't tell you
    h("How to read this");
    P.push(`<p class="sc-note">This is one run of a simulated world, with a little chance in it: run it again and the numbers will shift a bit, so trust the big moves more than the small ones. `
      + `The people are simulated from real conditions in each country (poverty, jobs, crowding, inequality, ties between people) and their happiness is the simulation's own, as it computes it, `
      + `but the events act through rough settings, not forecasts. It shows how pressures could spread, not what will happen.</p>`);
    $("storyBody").innerHTML = P.join("");
    $("story").hidden = false;
  }

  function chart() {
    const svg = $("chart"), W = svg.clientWidth || 600, Hh = svg.clientHeight || 260, pad = { l: 40, r: 12, t: 12, b: 26 };
    const ms = res.months, total = res.yrs * 12;
    const b = ms.map((m) => worldHappy(m.scenario)), a = b.map(() => worldHappy(res.start));   // a: where it began
    let lo = Math.min(...a, ...b), hi = Math.max(...a, ...b); const span = Math.max(0.2, hi - lo); lo -= span * 0.15; hi += span * 0.15;
    const x = (i) => pad.l + ((i + 1) / total) * (W - pad.l - pad.r), y = (v) => pad.t + (1 - (v - lo) / (hi - lo)) * (Hh - pad.t - pad.b);
    const line = (arr) => arr.map((v, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    const ticks = [lo + (hi - lo) * 0.2, lo + (hi - lo) * 0.5, lo + (hi - lo) * 0.8];
    const yrs = Array.from({ length: res.yrs }, (_, k) => k + 1);
    const bands = res.events.map((e) => `<rect x="${x(e.start - 1.5).toFixed(1)}" y="${pad.t}" width="${Math.max(2, x(Math.min(total, e.start - 1 + e.months) - 1) - x(e.start - 1.5)).toFixed(1)}" height="${Hh - pad.t - pad.b}" class="ev"/>`).join("");
    svg.setAttribute("viewBox", `0 0 ${W} ${Hh}`);
    svg.innerHTML = bands
      + ticks.map((t) => `<line x1="${pad.l}" x2="${W - pad.r}" y1="${y(t)}" y2="${y(t)}" class="grid"/><text x="${pad.l - 6}" y="${y(t) + 4}" class="ax" text-anchor="end">${t.toFixed(2)}</text>`).join("")
      + yrs.map((k) => `<text x="${x(k * 12 - 1)}" y="${Hh - 6}" class="ax" text-anchor="end">Year ${k}</text>`).join("")
      + `<path d="${line(a)}" class="l-normal"/><path d="${line(b)}" class="l-yours"/>`;
  }

  let feats = null, mapRows = null;
  async function loadMap() {
    if (feats) return feats;
    const d = await fetch("/geo/countries_low.json").then((r) => r.json());
    feats = d.f.map(([num, rings]) => [num, rings.map((flat) => { const o = []; let x = 0, y = 0; for (let i = 0; i < flat.length; i += 2) { x += flat[i]; y += flat[i + 1]; o.push([x / d.q, y / d.q]); } return o; })]);
    return feats;
  }
  function divColor(d) {
    const t = Math.max(-1, Math.min(1, d / 0.6));
    const mix = (c1, c2, f) => c1.map((v, i) => Math.round(v + (c2[i] - v) * f));
    const mid = [226, 231, 236], bad = [224, 72, 47], good = [17, 132, 91];
    return `rgb(${(t < 0 ? mix(mid, bad, -t) : mix(mid, good, t)).join(",")})`;
  }
  async function map(rows) {
    mapRows = new Map(rows.map((r) => [r.n.num, r]));
    const F = await loadMap(), cv = $("map"), r = cv.getBoundingClientRect(), dpr = Math.min(2, devicePixelRatio || 1);
    cv.width = r.width * dpr; cv.height = r.width * 0.5 * dpr; cv.style.height = r.width * 0.5 + "px";
    const ctx = cv.getContext("2d"), W = cv.width, Hh = cv.height;
    ctx.clearRect(0, 0, W, Hh);
    for (const [num, rings] of F) {
      const row = mapRows.get(num);
      ctx.fillStyle = row ? divColor(row.d) : "#d5dce3"; ctx.strokeStyle = "rgba(255,255,255,.7)"; ctx.lineWidth = 0.6 * dpr;
      for (const ring of rings) {
        if (Math.max(...ring.map((p) => p[0])) - Math.min(...ring.map((p) => p[0])) > 300) continue;
        ctx.beginPath(); ring.forEach(([lo, la], i) => { const X = ((lo + 180) / 360) * W, Y = ((90 - la) / 180) * Hh; i ? ctx.lineTo(X, Y) : ctx.moveTo(X, Y); });
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
    }
  }
  $("map").addEventListener("pointermove", (e) => {
    if (!feats || !mapRows) return;
    const cv = $("map"), r = cv.getBoundingClientRect(), lo = ((e.clientX - r.left) / r.width) * 360 - 180, la = 90 - ((e.clientY - r.top) / r.height) * 180;
    const even = (r, x) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > la) !== (yj > la) && x < ((xj - xi) * (la - yi)) / (yj - yi) + xi) c = !c; } return c; };
    // outlines across the 180° line (Fiji) are unwrapped first, or they claim a band of latitude round the world
    const inside = (ring) => { if (!ring.some((p, i) => i && Math.abs(p[0] - ring[i - 1][0]) > 180)) return even(ring, lo);
      let ox = 0, prev = ring[0][0]; const u = ring.map(([x, y], i) => { if (i) { x += ox; if (x - prev > 180) { ox -= 360; x -= 360; } else if (prev - x > 180) { ox += 360; x += 360; } prev = x; } return [x, y]; });
      if (Math.abs(u[u.length - 1][0] - u[0][0]) > 180) return even(ring, lo);
      return even(u, lo) || even(u, lo + 360) || even(u, lo - 360); };
    const hit = feats.find(([num, rings]) => mapRows.has(num) && rings.some(inside));
    const tip = $("mapTip");
    if (!hit) { tip.hidden = true; return; }
    const row = mapRows.get(hit[0]);
    tip.innerHTML = `<b>${esc(row.n.name)}</b><br>${nf.format(row.hn)} → ${nf.format(row.hs)} (${sgn(row.d)})`;
    tip.style.left = e.clientX - r.left + "px"; tip.style.top = e.clientY - r.top + "px"; tip.hidden = false;
  });
  $("map").addEventListener("pointerleave", () => { $("mapTip").hidden = true; });

  // ------------------------------------------------------------ sharing
  const RANGE = { stress: [-0.5, 0.6], irr: [-1, 1.5], leave: [-1, 3], kind: [-0.4, 0.5], pov: [-0.6, 0.6], unemp: [-0.6, 0.8], ineq: [-0.6, 0.6], dens: [-0.8, 0.5], net: [-0.6, 0.6], young: [-0.3, 0.3] };
  function safeCustom(c) {
    const pick = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k, v]) => RANGE[k] && typeof v === "number" && isFinite(v)).map(([k, v]) => [k, Math.max(RANGE[k][0], Math.min(RANGE[k][1], v))]));
    const nb = c && c.nb && typeof c.nb.stress === "number" ? { stress: Math.max(0, Math.min(0.06, c.nb.stress)) } : undefined;
    return { label: String((c && c.label) || "Your event").slice(0, 60), hint: String((c && c.hint) || "").slice(0, 240), p: pick(c && c.p), f: pick(c && c.f), nb, calm: !!(c && c.calm) };
  }
  function encode() {
    const s = JSON.stringify({ y: Number($("years").value), e: events.map((e) => [e.type, e.where, e.countries, e.strength, e.start, e.months, e.type === "custom" ? e.custom : undefined]) });
    return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function decode(h) {
    try {
      const s = JSON.parse(decodeURIComponent(escape(atob(h.replace(/-/g, "+").replace(/_/g, "/")))));
      if (s.y) $("years").value = String(s.y);
      return (s.e || []).filter((x) => TYPES[x[0]] || (x[0] === "custom" && x[6])).slice(0, 12).map((x) => {
        const e = newEvent(x[0], x[1], (x[2] || []).filter((c) => byCode().has(c)), STRENGTH[x[3]] ? x[3] : "serious", Number(x[4]) || 1, Number(x[5]) || 6);
        if (x[0] === "custom") e.custom = safeCustom(x[6]);
        return e;
      });
    } catch (e) { return null; }
  }
  $("share").addEventListener("click", async () => {
    const url = location.origin + location.pathname + "#s=" + encode();
    try { await navigator.clipboard.writeText(url); $("shareNote").textContent = "Link copied. Whoever opens it can run the same scenario."; }
    catch (e) { $("shareNote").textContent = url; }
  });

  // ------------------------------------------------------------ horde runs, paid with kudos
  const LEVELS = { Medium: 1e6, High: 2e6, Ultra: 4e6 };
  const store = { get: (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch (e) {} } };
  const post = (path, body) => fetch("/api/v1/" + path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })
    .then(async (r) => ({ code: r.status, body: await r.json().catch(() => ({})) }));
  let me = null, watching = new Set();
  const myKey = () => store.get("simhorde.browserKey");
  async function ensureKey() {
    if (myKey()) return myKey();
    const r = await post("workers", { name: "Anonymous browser", gpu: "Web browser", vram_gb: 0, client: "browser" });
    if (r.code !== 200) throw new Error(r.body.error || "couldn't set up kudos for this browser");
    store.set("simhorde.browserKey", r.body.key); return r.body.key;
  }
  const hordeCost = () => Math.round(LEVELS[$("level").value] * (Number($("years").value) * 12 + 2) * 30 / 1e8 * 10) / 10;
  function showWallet() {
    $("hordeCost").textContent = `This run costs ${hordeCost()} kudos.`;
    $("wallet").textContent = me ? `You have ${me.kudos.toLocaleString(undefined, { maximumFractionDigits: 1 })} kudos${me.devices > 1 ? ` across ${me.devices} linked devices` : ""}.`
      : "You have no kudos yet. Help power the shared world from this device (Help now, at the top), or link a device that has.";
  }
  async function refreshMe() {
    if (!myKey()) { me = null; showWallet(); return; }
    const r = await post("scenarios/mine", { key: myKey() }).catch(() => null);
    if (r && r.code === 200) { me = r.body; listRuns(r.body.scenarios); } else if (r && r.code === 401) me = null;
    showWallet();
  }
  function listRuns(list) {
    const ul = $("hordeRuns");
    ul.innerHTML = (list || []).map((x) => {
      const ev = x.spec.events.length, st = x.status === "queued" ? "waiting for a volunteer's card" : x.status === "running" ? `running: month ${x.progress} of ${x.spec.years * 12}`
        : x.status === "done" ? "finished" : "couldn't run: kudos returned";
      return `<li><b>${esc(x.spec.level)}, ${x.spec.years} year${x.spec.years > 1 ? "s" : ""}, ${ev} event${ev === 1 ? "" : "s"}</b><span class="st">${st}</span>${x.status === "done" ? `<button type="button" data-show="${x.id}">Show results</button>` : ""}</li>`;
    }).join("");
    (list || []).filter((x) => x.status === "queued" || x.status === "running").forEach((x) => watch(x.id));
  }
  function watch(id) {
    if (watching.has(id)) return; watching.add(id);
    const tick = async () => {
      const r = await post("scenarios/status", { key: myKey(), id }).catch(() => null);
      if (!r || r.code !== 200) { setTimeout(tick, 15000); return; }
      if (r.body.status === "done" || r.body.status === "failed") { watching.delete(id); refreshMe(); if (r.body.status === "done") showHorde(r.body); return; }
      refreshMe(); setTimeout(tick, 8000);
    };
    setTimeout(tick, 3000);
  }
  function showHorde(st) {
    if (running) return;
    const m = st.result.months, toObj = (row) => Object.fromEntries(Object.entries(row).map(([c, v]) => [c, { happy: v[0], leave: v[1] }]));
    const spec = st.spec, N = byCode();
    res = { months: m.slice(1).map((row, i) => ({ month: i + 1, scenario: toObj(row) })), start: toObj(m[0]), yrs: spec.years,
            events: spec.events.map((e) => ({ type: e.type, start: e.start, months: e.months })) };
    res.fit = fitFrom(res.start);
    $("out").hidden = false; $("bar").style.width = "100%"; $("progress").textContent = `Run by the horde at ${spec.level} detail.`;
    draw(true); $("out").scrollIntoView({ behavior: "smooth", block: "start" });
  }
  async function hordeRun() {
    const btn = $("hordeRun"); btn.disabled = true;
    try {
      await ensureKey();
      const spec = { level: $("level").value, years: Number($("years").value),
                     events: events.map((e) => ({ type: e.type, where: whereCodes(e), strength: e.strength, start: e.start, months: e.months })).filter((e) => e.where.length) };
      const r = await post("scenarios/new", { key: myKey(), spec });
      if (r.code === 200) { $("wallet").textContent = `Sent to the horde (${r.body.cost} kudos). ${r.body.ahead ? `${r.body.ahead} run${r.body.ahead > 1 ? "s" : ""} ahead of yours. ` : ""}You can leave this page and come back.`; watch(r.body.id); setTimeout(refreshMe, 1500); }
      else $("wallet").textContent = r.body.error || "That didn't go through.";
    } catch (e) { $("wallet").textContent = e.message; }
    btn.disabled = false;
  }
  $("hordeRun").addEventListener("click", hordeRun);
  $("level").addEventListener("change", showWallet);
  $("years").addEventListener("change", showWallet);
  $("hordeRuns").addEventListener("click", async (e) => {
    const id = e.target.dataset && e.target.dataset.show; if (!id) return;
    const r = await post("scenarios/status", { key: myKey(), id: Number(id) }); if (r.code === 200) showHorde(r.body);
  });
  $("linkForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    try {
      await ensureKey();
      const r = await post("link/use", { key: myKey(), code: $("linkCode").value });
      $("myCode").textContent = r.code === 200 ? "Linked." : (r.body.error || "That code didn't work.");
      if (r.code === 200) { $("linkCode").value = ""; refreshMe(); }
    } catch (err) { $("myCode").textContent = err.message; }
  });
  $("showCode").addEventListener("click", async () => {
    try { await ensureKey(); const r = await post("link/new", { key: myKey() }); $("myCode").textContent = r.code === 200 ? `${r.body.code} (works for ${r.body.hours} hours)` : (r.body.error || ""); }
    catch (err) { $("myCode").textContent = err.message; }
  });

  // ------------------------------------------------------------ start
  (async () => {
    [base, live] = await Promise.all([fetch("/scenario/base.json").then((r) => r.json()), fetch("/api/v1/globe").then((r) => r.json()).catch(() => null)]);
    const dl = document.createElement("datalist"); dl.id = "countryList";
    dl.innerHTML = base.nations.map((n) => `<option value="${esc(n.name)}">`).join(""); document.body.appendChild(dl);
    const h = location.hash.match(/s=([\w-]+)/);
    events = (h && decode(h[1])) || [];
    render();
    for (const t of ["change", "click", "keydown"]) $("events").addEventListener(t, onEvent);
    $("addEvent").addEventListener("click", () => { events.push(newEvent()); render(); });
    document.querySelectorAll("[data-preset]").forEach((b) => b.addEventListener("click", () => { events = PRESETS[b.dataset.preset](); render(); }));
    $("years").addEventListener("change", estimate);
    $("run").addEventListener("click", run);
    refreshMe();
    // what the scenario assistant (agent.js) uses to read and change the plan
    window.simScenario = {
      types: TYPES, regions: REGIONS, nations: base.nations, kindOf, leverText, safeCustom,
      get: () => events, set: (e) => { events = e; render(); }, make: newEvent,
      years: (y) => { if (y) { $("years").value = String(y); estimate(); } return Number($("years").value); },
      run: () => { run(); $("out").scrollIntoView({ behavior: "smooth", block: "start" }); }, running: () => running,
      whereText: (e) => e.where === "all" ? "everywhere" : REGIONS.includes(e.where) ? `in ${e.where}` : listNames(e.countries),
    };
    window.dispatchEvent(new Event("simscenario:ready"));
    addEventListener("resize", () => { if (res && res.months.length) draw(!running); });
  })();
})();
