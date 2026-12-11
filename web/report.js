// "Report" under each reply from Claude (the idea desk and the scenario sandbox): a visitor can flag a reply as
// offensive, harmful or wrong without leaving the page. Reports go to a private file for the developer (ideas.py,
// report()), with no name or address. Google Play requires this for apps that show AI-written replies.
(() => {
  const REASONS = ["Offensive or hateful", "Harmful or dangerous", "Sexual or violent", "Wrong or misleading", "Something else"];
  window.simReport = function (li, kind, asked, reply) {
    if (!li) return;
    const row = document.createElement("div");
    row.className = "ai-report";
    const btn = document.createElement("button");
    btn.type = "button"; btn.textContent = "Report this reply";
    row.appendChild(btn);
    li.appendChild(row);
    btn.addEventListener("click", () => {
      row.innerHTML = "";
      const sel = document.createElement("select");
      sel.setAttribute("aria-label", "Why are you reporting this reply?");
      sel.innerHTML = `<option value="">Why?</option>` + REASONS.map((r) => `<option>${r}</option>`).join("");
      const go = document.createElement("button"); go.type = "button"; go.textContent = "Send report";
      const no = document.createElement("button"); no.type = "button"; no.textContent = "Cancel";
      row.append(sel, go, no);
      no.addEventListener("click", () => { row.innerHTML = ""; row.appendChild(btn); });
      go.addEventListener("click", async () => {
        if (!sel.value) { sel.focus(); return; }
        go.disabled = true;
        let ok = false;
        try {
          const r = await fetch("/api/v1/ideas/chat", { method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ report: { kind, reason: sel.value, asked: String(asked || "").slice(0, 2000), reply: String(reply || "").slice(0, 4000) } }) });
          ok = r.ok;
        } catch (e) {}
        row.textContent = ok ? "Thanks. The developer will look at this reply." : "Couldn't send the report just now. Try again in a moment.";
      });
    });
  };
})();
