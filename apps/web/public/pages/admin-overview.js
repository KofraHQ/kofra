import { OS, api, compact, date, esc, icon, osLabel, timeAgo } from "/assets/ui.js";

export async function render(view, ctx) {
  ctx.setTitle("Overview");
  ctx.setCrumbs([["Admin"], ["Overview"]]);
  const s = await api("/api/v1/stats");
  const t = s.totals;
  const max = Math.max(1, ...s.daily.map((d) => d.n));
  const topMax = Math.max(1, ...s.topApps.map((a) => a.downloads));
  const osTotal = s.byOs.reduce((n, o) => n + o.downloads, 0) || 1;

  view.innerHTML = `
    <div class="page-head"><div><h1>Overview</h1><p>How ${esc(ctx.store.name)} is being used.</p></div>
      ${t.pendingReview ? `<a class="btn btn-primary" href="/console/review" data-link>${icon("clipboard-check")}<span>Review ${t.pendingReview} release${t.pendingReview > 1 ? "s" : ""}</span></a>` : ""}</div>
    <section class="ai-card" id="ai" style="margin-bottom:var(--s-6)">
      <h2>${icon("sparkles")}Store insights</h2>
      ${ctx.store.aiEnabled
        ? `<p class="text-muted" id="ai-lead">Let the AI assistant read this month's installs, ratings, reviews, crashes and listings, and point out what needs attention.</p>
           <div style="margin-top:var(--s-4)"><button class="btn btn-primary" type="button" data-action="insights">${icon("sparkles")}<span>Analyse the store</span></button></div>
           <div id="ai-out"></div>`
        : `<p class="text-muted">Connect an AI endpoint (any OpenAI-compatible API, including self-hosted models) to get written insights about your store.</p>
           <div style="margin-top:var(--s-4)"><a class="btn btn-secondary" href="/console/settings#ai" data-link>Connect AI</a></div>`}
    </section>
    <div class="kpis">
      ${kpi("Installs, 30 days", compact(t.downloads30d), `${compact(t.downloads)} all time`)}
      ${kpi("Apps", t.apps, `${t.releases} live releases`)}
      ${kpi("People", t.users, "active accounts")}
      ${kpi("Waiting for review", t.pendingReview, t.pendingReview ? "releases" : "All caught up")}
    </div>
    <div class="overview-grid">
      <section class="card panel"><div class="panel-head"><h2>Installs per day</h2><p>Last 30 days</p></div>
        <div class="bars tall" role="img" aria-label="${t.downloads30d} installs in the last 30 days">${s.daily.map((d) => `<span style="--h:${Math.round((d.n / max) * 100)}%" title="${esc(date(d.day))}: ${d.n}"></span>`).join("")}</div>
        <div class="bars-axis"><span>${esc(date(s.daily[0]?.day))}</span><span>Today</span></div>
      </section>
      <section class="card panel"><div class="panel-head"><h2>By platform</h2><p>Installs, last 30 days</p></div>
        <ul class="meter-list">${s.byOs.length ? s.byOs.map((o) => `<li>${icon((OS[o.os] ?? OS.any).icon, "icon-sm")}<span>${esc(osLabel(o.os))}</span>
          <div class="meter"><span style="width:${(o.downloads / osTotal) * 100}%"></span></div><span class="num text-muted">${Math.round((o.downloads / osTotal) * 100)}%</span></li>`).join("") : `<li class="text-muted">No installs yet</li>`}</ul>
      </section>
      <section class="card panel span-2"><div class="panel-head"><h2>Most installed apps</h2><p>Last 30 days</p></div>
        <ol class="rank">${s.topApps.filter((a) => a.downloads).map((a) => `<li><a href="/apps/${esc(a.slug)}" data-link>${esc(a.name)}</a>
          <div class="meter"><span style="width:${(a.downloads / topMax) * 100}%"></span></div><span class="num">${compact(a.downloads)}</span></li>`).join("") || `<li class="text-muted">No installs yet</li>`}</ol>
      </section>
    </div>`;

  view.querySelector("#ai").addEventListener("click", async (e) => {
    const b = e.target.closest('[data-action="insights"]');
    if (!b) return;
    b.disabled = true;
    b.lastChild.textContent = "Analysing…";
    const out = view.querySelector("#ai-out");
    try {
      const r = await api("/api/v1/ai/insights");
      view.querySelector("#ai-lead").textContent = r.headline;
      out.innerHTML = `<ul class="ai-insights">${r.insights.map((i) => `<li class="k-${esc(i.kind)}"><b>${icon(KIND[i.kind] ?? "info", "icon-sm")}${esc(i.title)}</b><p>${esc(i.detail)}</p>${i.action ? `<p class="action">${esc(i.action)}</p>` : ""}</li>`).join("")}</ul>
        <p class="help" style="margin-top:var(--s-3)">Generated ${esc(timeAgo(r.generatedAt))} from store data. Check before acting on it.</p>`;
      b.lastChild.textContent = "Analyse again";
    } catch (err) {
      out.innerHTML = `<div class="alert alert-danger">${icon("triangle-alert")}<span>${esc(err.message)}</span></div>`;
      b.lastChild.textContent = "Try again";
    }
    b.disabled = false;
  });
}

const KIND = { risk: "triangle-alert", opportunity: "arrow-right", info: "info" };

const kpi = (label, value, sub) => `<div class="card kpi"><span>${esc(label)}</span><b class="num">${esc(value)}</b><small>${esc(sub)}</small></div>`;
