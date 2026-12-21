// The pages: Home, Apps, Top charts, Categories, Search, an app's page, Library and Settings.
import {
  APP_TYPES, actionOf, appIcon, avatar, bytes, catalogue, compact, date, esc, findApp, getButton, gradient, hydrate,
  icon, installApp, invoke, loadInstalled, modal, openApp, osIcon, platformIcons, platformLabel, plural, problem, ratingTag, refreshButtons,
  skeletonCards, stars, state, thisComputer, timeAgo, toast, toneOf, TONES, typeOf, updateBadge,
} from "./core.js";

const DAY = 86_400_000;
const isNew = (a) => a.firstPublishedAt && Date.now() - Date.parse(a.firstPublishedAt) < 21 * DAY;
/** Ratings weighted towards the average, so one five-star review doesn't top the chart. */
const score = (a) => (a.rating * a.ratingCount + 3.5 * 5) / (a.ratingCount + 5);
const popularity = (a) => (a.downloads30d || 0) * 3 + (a.downloads || 0);

export function card(app) {
  const sub = app.category || typeOf(app.type).label;
  return `<article class="card" data-href="#/app/${esc(app.slug)}" tabindex="0" aria-label="${esc(app.name)}">
    ${isNew(app) ? `<span class="tag accent corner">New</span>` : state.updates.has(app.slug) ? `<span class="tag accent corner">Update</span>` : ""}
    ${appIcon(app)}
    <div><div class="card-name">${esc(app.name)}</div><div class="card-sub">${esc(sub)}</div>${platformIcons(app.platforms)}</div>
    <div class="card-foot">${ratingTag(app)}${getButton(app)}</div>
  </article>`;
}

function rowCard(app, rank) {
  return `<article class="row-card" data-href="#/app/${esc(app.slug)}" tabindex="0">
    ${rank ? `<span class="rank">${rank}</span>` : ""}${appIcon(app)}
    <div class="body"><b>${esc(app.name)}</b><p>${esc(app.summary)}</p>
      <div class="meta">${ratingTag(app)}<span>${esc(app.publisher ?? "")}</span><span class="tag">${icon(typeOf(app.type).icon)}${esc(typeOf(app.type).label)}</span></div>
    </div>
    ${getButton(app)}
  </article>`;
}

function shelf(title, apps, more) {
  if (!apps.length) return "";
  return `<section class="section">
    <div class="section-head"><h2><a href="${more}">${esc(title)} ${icon("chevron-right")}</a></h2><a class="more" href="${more}">See all</a></div>
    <div class="shelf">
      <button class="shelf-btn prev" aria-label="Scroll left">${icon("chevron-left")}</button>
      <div class="shelf-track">${apps.map(card).join("")}</div>
      <button class="shelf-btn next" aria-label="Scroll right">${icon("chevron-right")}</button>
    </div>
  </section>`;
}

function wireShelves(root) {
  root.querySelectorAll(".shelf").forEach((s) => {
    const track = s.querySelector(".shelf-track");
    const prev = s.querySelector(".prev");
    const next = s.querySelector(".next");
    const sync = () => {
      prev.disabled = track.scrollLeft < 12;
      next.disabled = track.scrollLeft + track.clientWidth >= track.scrollWidth - 12;
      s.classList.toggle("more-left", !prev.disabled);
      s.classList.toggle("more-right", !next.disabled);
    };
    prev.onclick = () => track.scrollBy({ left: -track.clientWidth * 0.85 });
    next.onclick = () => track.scrollBy({ left: track.clientWidth * 0.85 });
    track.addEventListener("scroll", sync, { passive: true });
    new ResizeObserver(sync).observe(track);
    sync();
  });
}

/* ---------------- Home ---------------- */

let heroTimer = null;

export async function home(page) {
  page.innerHTML = `<div class="skel hero"></div>${skeletonCards(6)}`;
  const apps = await catalogue();
  if (!apps.length) {
    page.innerHTML = `<div class="empty"><div class="art">${icon("inbox")}</div><h3>No apps yet</h3><p>When publishers add apps to ${esc(state.store?.name ?? "this store")}, they show up here.</p></div>`;
    return;
  }
  const promoted = apps.filter((a) => a.promotedAt).sort((a, b) => Date.parse(b.promotedAt) - Date.parse(a.promotedAt));
  const rest = apps.filter((a) => !a.promotedAt).sort((a, b) => score(b) * 2 + Math.log1p(popularity(b)) - (score(a) * 2 + Math.log1p(popularity(a))));
  const featured = [...promoted, ...rest].slice(0, 4);

  const forMe = apps.filter((a) => a.match);
  const fresh = [...apps].sort((a, b) => Date.parse(b.updatedAt ?? 0) - Date.parse(a.updatedAt ?? 0));
  const top = apps.filter((a) => a.ratingCount > 0).sort((a, b) => score(b) - score(a));
  const popular = [...apps].sort((a, b) => popularity(b) - popularity(a));

  const byCategory = new Map();
  for (const a of apps) if (a.category) byCategory.set(a.category, [...(byCategory.get(a.category) ?? []), a]);
  const collections = [...byCategory.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 3);

  const types = new Map();
  for (const a of apps) types.set(a.type, (types.get(a.type) ?? 0) + 1);

  page.innerHTML = `
    ${hero(featured)}
    <div class="chips" style="margin-top:24px">${[...types.entries()].sort((a, b) => b[1] - a[1]).map(([t, n]) =>
      `<a class="chip" href="#/apps?type=${esc(t)}">${icon(typeOf(t).icon)}${esc(typeOf(t).plural)}<span class="count">${n}</span></a>`).join("")}</div>
    ${shelf(`Made for ${thisComputer()}`, forMe.slice(0, 16), "#/apps?device=1")}
    ${shelf("New and updated", fresh.slice(0, 16), "#/apps?sort=new")}
    ${collections.length ? `<section class="section"><div class="section-head"><h2>Collections</h2></div><div class="collections">${collections.map(([name, list], i) => `
      <article class="collection" data-href="#/apps?category=${encodeURIComponent(name)}" style="background:${gradient(toneOf(name) + i)}">
        <div><h3>${esc(name)}</h3><p>${plural(list.length, "app")} · ${esc(list.slice(0, 3).map((a) => a.name).join(", "))}</p></div>
        <div class="stack">${list.slice(0, 4).map((a) => appIcon(a)).join("")}</div>
        <span class="go">${icon("arrow-right")}</span>
      </article>`).join("")}</div></section>` : ""}
    ${shelf("Top rated", top.slice(0, 16), "#/apps?sort=rating")}
    ${shelf("Most popular", popular.slice(0, 16), "#/apps?sort=popular")}
  `;
  wireHero(page, featured.length);
  wireShelves(page);
  hydrate(page);
}

function hero(featured) {
  if (!featured.length) return "";
  const slide = (a, i) => {
    const tone = a.promoTone ?? toneOf(a.slug);
    const [c1, c2] = TONES[tone % 8];
    return `<div class="hero-slide ${i === 0 ? "on" : ""}" data-i="${i}">
      <div class="hero-bg" style="background:linear-gradient(120deg, ${c2} 0%, ${c1} 100%)"></div>
      <div class="hero-grid"></div>
      <div class="hero-copy">
        <span class="hero-eyebrow">${icon("sparkles", "sm")} ${a.promotedAt ? "Featured" : "Spotlight"}</span>
        <h2>${esc(a.promoHeadline || a.name)}</h2>
        <p>${esc(a.summary)}</p>
        <div class="hero-cta">
          <button class="btn primary lg hero-get" data-slug="${esc(a.slug)}">${heroLabel(a)}</button>
          <a class="btn glass lg" href="#/app/${esc(a.slug)}">See details</a>
        </div>
        <div class="hero-meta">
          ${a.ratingCount ? `<span>${icon("star", "sm fill")} ${a.rating.toFixed(1)}</span>` : ""}
          <span>${icon(typeOf(a.type).icon, "sm")} ${esc(typeOf(a.type).label)}</span>
          ${a.downloads ? `<span>${icon("download", "sm")} ${compact(a.downloads)} installs</span>` : ""}
        </div>
      </div>
      <div class="hero-art">
        <div class="hero-card-2"></div>
        <div class="hero-card">
          ${appIcon(a)}
          <b>${esc(a.name)}</b><small>${esc(a.publisher ?? "")}</small>
          <div class="lines"><i></i><i></i><i></i></div>
          ${a.ratingCount ? `<div class="rate">${stars(a.rating)} <span>${a.rating.toFixed(1)}</span></div>` : ""}
        </div>
      </div>
    </div>`;
  };
  return `<section class="hero" id="hero">
    <div class="hero-slides">${featured.map(slide).join("")}</div>
    ${featured.length > 1 ? `<div class="hero-nav"><button data-dir="-1" aria-label="Previous">${icon("chevron-left")}</button><button data-dir="1" aria-label="Next">${icon("chevron-right")}</button></div>` : ""}
    ${featured.length > 1 ? `<div class="hero-thumbs">${featured.map((a, i) => `
      <button class="hero-thumb ${i === 0 ? "on" : ""}" data-i="${i}">${appIcon(a)}<div><b>${esc(a.name)}</b><small>${esc(a.category ?? typeOf(a.type).label)}</small></div><span class="meter"><i></i></span></button>`).join("")}</div>` : ""}
  </section>`;
}

function heroLabel(a) {
  const k = actionOf(a).kind;
  return k === "update" ? `${icon("download")} Update` : k === "open" ? `${icon("external-link")} Open` : k === "done" ? `${icon("check")} Installed` : k === "view" ? "View builds" : `${icon("download")} Get`;
}

function wireHero(page, n) {
  clearInterval(heroTimer);
  const el = page.querySelector("#hero");
  if (!el) return;
  page.querySelectorAll(".hero-get").forEach((b) => b.addEventListener("click", () => {
    const a = findApp(b.dataset.slug);
    const k = actionOf(a).kind;
    if (k === "get" || k === "update") installApp(a.slug, a.name);
    else if (k === "open") openApp(a.slug, a.name);
    else location.hash = `#/app/${a.slug}`;
  }));
  if (n < 2) return;
  let i = 0;
  const slides = [...el.querySelectorAll(".hero-slide")];
  // Slides move sideways like a carousel: the next one comes in from the side it's on while the current one
  // leaves the other way. One transform per slide, so nothing fades out and leaves an empty banner, which is
  // what WebKit (Kofra Desktop on macOS) showed with the old cross-fade.
  const show = (to, dir = 1) => {
    const from = i;
    i = (to + n) % n;
    if (i === from) return;
    const incoming = slides[i];
    const outgoing = slides[from];
    incoming.classList.add("enter");
    incoming.style.transform = `translateX(${dir * 100}%)`;
    void incoming.offsetWidth; // place it off to the side before it moves in
    incoming.classList.remove("enter");
    incoming.style.transform = "";
    incoming.classList.add("on");
    outgoing.classList.remove("on");
    outgoing.style.transform = `translateX(${-dir * 100}%)`;
    el.querySelectorAll(".hero-thumb").forEach((t) => {
      t.classList.toggle("on", Number(t.dataset.i) === i);
      const m = t.querySelector(".meter i");
      m.style.animation = "none";
      void m.offsetWidth; // restart the progress line
      m.style.animation = "";
    });
  };
  const restart = () => { clearInterval(heroTimer); heroTimer = setInterval(() => { if (!el.matches(":hover") && document.contains(el)) show(i + 1); }, 7000); };
  el.querySelectorAll(".hero-nav button").forEach((b) => b.addEventListener("click", () => { const d = Number(b.dataset.dir); show(i + d, d); restart(); }));
  el.querySelectorAll(".hero-thumb").forEach((t) => t.addEventListener("click", () => { const to = Number(t.dataset.i); show(to, to < i ? -1 : 1); restart(); }));
  restart();
}

/* ---------------- Apps (browse) ---------------- */

const SORTS = { popular: "Most popular", rating: "Top rated", new: "Newest", name: "Name" };

export async function apps(page, params) {
  page.innerHTML = `<div class="page-head"><div><h1>Apps</h1></div></div>${skeletonCards(12)}`;
  const all = await catalogue();
  const type = params.get("type") ?? "";
  const category = params.get("category") ?? "";
  const sort = SORTS[params.get("sort")] ? params.get("sort") : "popular";
  const device = params.get("device") === "1";

  let list = all.filter((a) => (!type || a.type === type) && (!category || a.category === category) && (!device || a.match));
  list = [...list].sort({
    popular: (a, b) => popularity(b) - popularity(a),
    rating: (a, b) => score(b) - score(a),
    new: (a, b) => Date.parse(b.updatedAt ?? 0) - Date.parse(a.updatedAt ?? 0),
    name: (a, b) => a.name.localeCompare(b.name),
  }[sort]);

  const types = [...new Set(all.map((a) => a.type))];
  const cats = [...new Set(all.map((a) => a.category).filter(Boolean))].sort();
  const link = (changes) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) v ? p.set(k, v) : p.delete(k);
    return `#/apps${p.toString() ? `?${p}` : ""}`;
  };
  const title = category || (type ? typeOf(type).plural : device ? `For your ${thisComputer()}` : "Apps");

  page.innerHTML = `
    <div class="page-head">
      <div><h1>${esc(title)}</h1><p>${plural(list.length, "app")}${category && type ? ` · ${esc(typeOf(type).plural)}` : ""}</p></div>
      <div class="actions">
        <select class="select" id="cat" style="width:190px"><option value="">All categories</option>${cats.map((c) => `<option ${c === category ? "selected" : ""}>${esc(c)}</option>`).join("")}</select>
        <select class="select" id="sort" style="width:160px">${Object.entries(SORTS).map(([k, v]) => `<option value="${k}" ${k === sort ? "selected" : ""}>${v}</option>`).join("")}</select>
      </div>
    </div>
    <div class="chips" style="margin-bottom:20px">
      <a class="chip ${!type ? "on" : ""}" href="${esc(link({ type: "" }))}">All</a>
      ${types.map((t) => `<a class="chip ${t === type ? "on" : ""}" href="${esc(link({ type: t }))}">${icon(typeOf(t).icon)}${esc(typeOf(t).plural)}</a>`).join("")}
      <a class="chip ${device ? "on" : ""}" href="${esc(link({ device: device ? "" : "1" }))}">${icon(osIcon(state.boot?.os))}Only for this ${esc(thisComputer())} computer</a>
    </div>
    ${list.length ? `<div class="grid">${list.map(card).join("")}</div>` : `<div class="empty"><div class="art">${icon("search")}</div><h3>Nothing here</h3><p>No apps match these filters.</p><a class="btn" href="#/apps">Clear filters</a></div>`}
  `;
  page.querySelector("#cat").onchange = (e) => (location.hash = link({ category: e.target.value }));
  page.querySelector("#sort").onchange = (e) => (location.hash = link({ sort: e.target.value === "popular" ? "" : e.target.value }));
  hydrate(page);
}

/* ---------------- Top charts ---------------- */

const CHARTS = { downloads: "Most downloaded", trending: "Trending", rating: "Top rated" };

export async function top(page, params) {
  page.innerHTML = `<div class="page-head"><div><h1>Top charts</h1></div></div>${skeletonCards(8)}`;
  const all = await catalogue();
  const chart = CHARTS[params.get("chart")] ? params.get("chart") : "downloads";
  const type = params.get("type") ?? "";
  const rows = all
    .filter((a) => !type || a.type === type)
    .filter((a) => chart !== "rating" || a.ratingCount > 0)
    .sort({
      downloads: (a, b) => (b.downloads || 0) - (a.downloads || 0),
      trending: (a, b) => (b.downloads30d || 0) - (a.downloads30d || 0),
      rating: (a, b) => score(b) - score(a),
    }[chart])
    .slice(0, 50);
  const types = [...new Set(all.map((a) => a.type))];
  const link = (changes) => {
    const p = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) v ? p.set(k, v) : p.delete(k);
    return `#/top${p.toString() ? `?${p}` : ""}`;
  };
  page.innerHTML = `
    <div class="page-head">
      <div><h1>Top charts</h1><p>What people in ${esc(state.store?.name ?? "the store")} use most.</p></div>
      <div class="actions">
        <select class="select" id="kind" style="width:190px"><option value="">All kinds</option>${types.map((t) => `<option value="${esc(t)}" ${t === type ? "selected" : ""}>${esc(typeOf(t).plural)}</option>`).join("")}</select>
      </div>
    </div>
    <div class="seg" style="margin-bottom:20px">${Object.entries(CHARTS).map(([k, v]) => `<button data-chart="${k}" class="${k === chart ? "on" : ""}">${v}</button>`).join("")}</div>
    ${rows.length ? `<div class="rows charts">${rows.map((a, i) => rowCard(a, i + 1)).join("")}</div>` : `<div class="empty"><div class="art">${icon("trophy")}</div><h3>Nothing to rank yet</h3><p>Charts fill in as people install and rate apps.</p></div>`}`;
  page.querySelectorAll("[data-chart]").forEach((b) => (b.onclick = () => (location.hash = link({ chart: b.dataset.chart === "downloads" ? "" : b.dataset.chart }))));
  page.querySelector("#kind").onchange = (e) => (location.hash = link({ type: e.target.value }));
  hydrate(page);
}

/* ---------------- Categories ---------------- */

export async function categories(page) {
  page.innerHTML = `<div class="page-head"><div><h1>Categories</h1></div></div>${skeletonCards(8)}`;
  const all = await catalogue();
  const cats = new Map();
  for (const a of all) if (a.category) cats.set(a.category, [...(cats.get(a.category) ?? []), a]);
  const types = new Map();
  for (const a of all) types.set(a.type, (types.get(a.type) ?? 0) + 1);
  const glyphFor = (list) => typeOf(list.map((a) => a.type).sort((x, y) => list.filter((a) => a.type === y).length - list.filter((a) => a.type === x).length)[0]).icon;
  page.innerHTML = `
    <div class="page-head"><div><h1>Categories</h1><p>Everything in ${esc(state.store?.name ?? "the store")}, sorted by what it's for.</p></div></div>
    <div class="tiles">${[...cats.entries()].sort((a, b) => b[1].length - a[1].length).map(([name, list]) => `
      <article class="tile" data-href="#/apps?category=${encodeURIComponent(name)}" style="background:${gradient(toneOf(name), 140)}">
        <svg class="glyph icon"><use href="icons.svg#i-${glyphFor(list)}"/></svg>
        <b>${esc(name)}</b><small>${plural(list.length, "app")}</small>
      </article>`).join("")}</div>
    <section class="section">
      <div class="section-head"><h2>By kind</h2></div>
      <div class="tiles">${[...types.entries()].sort((a, b) => b[1] - a[1]).map(([t, n], i) => `
        <article class="tile" data-href="#/apps?type=${esc(t)}" style="background:${gradient(i + 5, 160)}">
          <svg class="glyph icon"><use href="icons.svg#i-${typeOf(t).icon}"/></svg>
          <b>${esc(typeOf(t).plural)}</b><small>${plural(n, "app")}</small>
        </article>`).join("")}</div>
    </section>`;
}

/* ---------------- Search ---------------- */

export async function search(page, params) {
  const q = (params.get("q") ?? "").trim();
  const type = params.get("type") ?? "";
  page.innerHTML = `<div class="page-head"><div><h1>Results for “${esc(q)}”</h1></div></div>${skeletonCards(6)}`;
  const list = (await invoke("list_apps", { q, kind: null })).items;
  const shown = type ? list.filter((a) => a.type === type) : list;
  const types = [...new Set(list.map((a) => a.type))];
  page.innerHTML = `
    <div class="page-head"><div><h1>Results for “${esc(q)}”</h1><p>${plural(shown.length, "app")}</p></div></div>
    ${types.length > 1 ? `<div class="chips" style="margin-bottom:18px">
      <a class="chip ${!type ? "on" : ""}" href="#/search?q=${encodeURIComponent(q)}">All<span class="count">${list.length}</span></a>
      ${types.map((t) => `<a class="chip ${t === type ? "on" : ""}" href="#/search?q=${encodeURIComponent(q)}&type=${esc(t)}">${icon(typeOf(t).icon)}${esc(typeOf(t).plural)}<span class="count">${list.filter((a) => a.type === t).length}</span></a>`).join("")}
    </div>` : ""}
    ${shown.length ? `<div class="rows">${shown.map((a) => rowCard(a)).join("")}</div>` : `<div class="empty"><div class="art">${icon("search")}</div><h3>No results</h3><p>Nothing matches “${esc(q)}”. Try another word, or browse by category.</p><a class="btn" href="#/categories">Browse categories</a></div>`}`;
  hydrate(page);
}

/* ---------------- An app's page ---------------- */

export async function detail(page, slug) {
  page.innerHTML = `<div class="detail"><div class="skel" style="height:520px;border-radius:18px"></div><div><div class="skel" style="height:300px;border-radius:16px"></div><div class="skel" style="height:200px;border-radius:16px;margin-top:16px"></div></div></div>`;
  const [d, reviews] = await Promise.all([invoke("app_detail", { slug }), invoke("app_reviews", { slug, page: 1 }).catch(() => ({ items: [] }))]);
  const app = findApp(slug) ?? d;
  const tone = toneOf(d.slug);
  const latest = d.latest;
  const samples = state.boot.mode === "samples";
  const signedIn = !!state.boot.user && !samples;
  const ratingsTotal = d.rating.count || 0;

  page.classList.add("wide");
  page.innerHTML = `
    <div class="detail-backdrop" style="background:${gradient(tone, 120)}"></div>
    <div class="page-inner" style="max-width:1440px;margin:0 auto">
    <div class="detail">
      <aside class="summary-card">
        ${appIcon({ ...d, type: d.type })}
        <h1>${esc(d.name)}</h1>
        <div class="publisher">${esc(d.publisher ?? "")}</div>
        <div class="stats">
          <div><b>${ratingsTotal ? `${d.rating.average.toFixed(1)} ${icon("star")}` : "–"}</b><small>${ratingsTotal ? plural(ratingsTotal, "rating") : "No ratings"}</small></div>
          <div><b>${compact(d.downloads.total)}</b><small>Installs</small></div>
          <div><b>${compact(d.likes.count)}</b><small>Likes</small></div>
        </div>
        <div class="install-row">
          <button class="btn primary lg install-btn" data-install="${esc(d.slug)}"><span class="bar"></span><span class="label"></span></button>
          <details class="account-menu app-more" hidden>
            <summary class="btn lg" aria-label="More for ${esc(d.name)}" title="More">${icon("ellipsis")}</summary>
            <div class="menu" role="menu"></div>
          </details>
        </div>
        <div class="file-line">${d.match ? `${esc(d.match.fileName)} · ${bytes(d.match.size)} · ${esc(platformLabel(d.match))}` : d.locked ? "You don't have access to this app yet" : `No build for ${esc(thisComputer())}. See All downloads`}</div>
        <div class="trust">
          ${d.match?.sha256 || samples ? `<span class="tag ok">${icon("shield-check")} Checksum verified</span>` : ""}
          ${d.match?.signed ? `<span class="tag ok">${icon("circle-check")} Signed</span>` : ""}
          ${latest?.channel && latest.channel !== "stable" ? `<span class="tag accent">${esc(latest.channel)}</span>` : ""}
        </div>
        <div class="side-actions">
          <button class="btn ${d.likes.likedByMe ? "liked" : ""}" id="like" title="Like">${icon("heart")} <span>${d.likes.likedByMe ? "Liked" : "Like"}</span></button>
          <button class="btn" id="share" title="Copy the link to this app">${icon("link")} Copy link</button>
          ${state.boot.storeUrl ? `<button class="btn" id="web" title="Open in your browser">${icon("external-link")}</button>` : ""}
        </div>
      </aside>

      <div>
        ${d.screenshots.length ? `<section class="panel shots"><h2>Screenshots</h2>
          <div class="shelf"><button class="shelf-btn prev">${icon("chevron-left")}</button>
          <div class="shots-track shelf-track">${d.screenshots.map((s, i) => `<div class="shot" data-shot="${i}" data-media="${esc(s.url)}"></div>`).join("")}</div>
          <button class="shelf-btn next">${icon("chevron-right")}</button></div></section>` : ""}

        <section class="panel">
          <h2>Description</h2>
          <div class="prose clamp selectable" id="desc">${esc(d.description || d.summary)}</div>
          <button class="btn link" id="more" style="margin-top:10px" hidden>Show more</button>
        </section>

        ${latest ? `<section class="panel"><h2>What's new <small>Version ${esc(latest.version)} · ${timeAgo(latest.publishedAt)}</small></h2>
          <div class="whats-new"><span class="ver">${icon("sparkles")}</span><div class="prose selectable">${esc(latest.notes || "Bug fixes and improvements.")}</div></div></section>` : ""}

        <section class="panel">
          <h2>Ratings and reviews</h2>
          <div class="ratings">
            <div class="big-rating"><b>${ratingsTotal ? d.rating.average.toFixed(1) : "–"}</b>${stars(d.rating.average || 0)}<div class="faint small" style="margin-top:6px">${ratingsTotal ? plural(ratingsTotal, "rating") : "No ratings yet"}</div></div>
            <div class="histogram">${d.rating.histogram.map((h) => `<div><span>${h.star}</span><span class="track"><i style="width:${ratingsTotal ? (h.count / ratingsTotal) * 100 : 0}%"></i></span><span>${compact(h.count)}</span></div>`).join("")}</div>
          </div>
          <div class="rate-me">${rateForm(d, signedIn, samples)}</div>
          ${reviews.items.length ? `<div class="reviews">${reviews.items.filter((r) => r.body || r.rating).slice(0, 6).map((r) => `
            <article class="review"><header>${avatar(r.author)}<div><b>${esc(r.author ?? "Someone")}</b><small>${timeAgo(r.updatedAt)}${r.version ? ` · version ${esc(r.version)}` : ""}</small></div></header>
              ${stars(r.rating)}${r.body ? `<p class="selectable">${esc(r.body)}</p>` : ""}</article>`).join("")}</div>` : ""}
        </section>

        <section class="panel">
          <h2>Additional information</h2>
          <div class="facts selectable">
            ${fact("user", "Published by", d.publisher)}
            ${fact("tag", "Category", d.category)}
            ${fact(typeOf(d.type).icon, "Kind", typeOf(d.type).label)}
            ${fact("git-branch", "Version", latest?.version)}
            ${fact("calendar", "Updated", date(latest?.publishedAt))}
            ${fact("hard-drive", "Size", d.match ? bytes(d.match.size) : null)}
            ${fact("trending-up", "Installs in the last 30 days", d.downloads.last30Days ? compact(d.downloads.last30Days) : null)}
            ${platformsFact(latest?.files ?? [])}
          </div>
        </section>

        ${latest?.files?.length ? `<section class="panel"><h2>All downloads <small>Version ${esc(latest.version)}</small></h2>
          ${filesTable(d, latest)}
          ${d.releases.length > 1 ? `<details class="older"><summary>Earlier versions (${d.releases.length - 1})</summary>${d.releases.slice(1).map((r) => `
            <h3 style="font-size:14px;margin:18px 0 6px">${esc(r.version)} <span class="faint small">${date(r.publishedAt)}</span></h3>${filesTable(d, r)}`).join("")}</details>` : ""}
        </section>` : ""}
      </div>
    </div></div>`;

  // The big button follows the install state, like the Get buttons do.
  const btn = page.querySelector(".install-btn");
  const paint = () => {
    const a = actionOf({ ...app, match: d.match });
    const v = state.updates.get(d.slug)?.to ?? latest?.version;
    const labels = { get: `${icon("download")} Install`, update: `${icon("download")} Update to ${esc(v)}`, open: `${icon("check")} Open`, done: `${icon("check")} Installed`, view: `Not available for ${esc(thisComputer())}`, busy: a.label === "Installing" ? `<span class="spinner"></span> Installing…` : `Downloading ${a.label}` };
    btn.querySelector(".label").innerHTML = labels[a.kind];
    btn.classList.toggle("busy", a.kind === "busy");
    btn.classList.toggle("primary", a.kind !== "done" && a.kind !== "open");
    btn.classList.toggle("is-open", a.kind === "open");
    paintMore();
    btn.disabled = a.kind === "view" || a.kind === "busy";
    btn.style.setProperty("--p", a.p ?? 0);
  };
  // "…" holds what else can be done with an installed app: install it again, find it, uninstall it.
  const appMore = page.querySelector(".app-more");
  function paintMore() {
    const item = state.installed.get(d.slug);
    const busy = state.progress.has(d.slug);
    appMore.hidden = !item || busy;
    if (appMore.hidden) { appMore.open = false; return; }
    const place = item.place ?? {};
    appMore.querySelector(".menu").innerHTML = `
      <button type="button" role="menuitem" data-more="again">${icon("refresh-cw")}<span>Install again</span></button>
      ${place.folder ? `<button type="button" role="menuitem" data-more="show">${icon("folder-open")}<span>Show where it's installed</span></button>` : ""}
      ${place.remove ? `<button type="button" role="menuitem" data-more="uninstall" class="danger">${icon("trash-2")}<span>Uninstall</span></button>` : ""}`;
  }
  appMore.addEventListener("click", (e) => {
    const b = e.target.closest("[data-more]");
    if (!b) return;
    appMore.open = false;
    if (b.dataset.more === "again") installApp(d.slug, d.name);
    if (b.dataset.more === "show") invoke("show_app", { slug: d.slug }).catch((err) => toast("err", "Couldn't show where it's installed", String(err)));
    if (b.dataset.more === "uninstall") uninstall(d);
  });
  btn.addEventListener("refresh", paint);
  btn.addEventListener("click", () => {
    const k = actionOf({ ...app, match: d.match }).kind;
    if (k === "open") openApp(d.slug, d.name);
    else if (k === "done") reinstall(d);
    else installApp(d.slug, d.name);
  });
  paint();

  const desc = page.querySelector("#desc");
  const more = page.querySelector("#more");
  requestAnimationFrame(() => { more.hidden = desc.scrollHeight <= desc.clientHeight + 2; });
  more.onclick = () => { desc.classList.toggle("clamp"); more.textContent = desc.classList.contains("clamp") ? "Show more" : "Show less"; };

  const like = page.querySelector("#like");
  like.onclick = async () => {
    const on = !like.classList.contains("liked");
    like.classList.toggle("liked", on);
    like.querySelector("span").textContent = on ? "Liked" : "Like";
    try { await invoke("set_like", { slug: d.slug, liked: on }); } catch (e) {
      like.classList.toggle("liked", !on);
      like.querySelector("span").textContent = !on ? "Liked" : "Like";
      toast("err", "Couldn't save your like", String(e));
    }
  };
  page.querySelector("#share").onclick = async () => {
    const link = state.boot.storeUrl ? `${state.boot.storeUrl}/apps/${d.slug}` : d.name;
    try { await navigator.clipboard.writeText(link); toast("ok", "Link copied", link); } catch { toast("err", "Couldn't copy the link"); }
  };
  page.querySelector("#web")?.addEventListener("click", () => invoke("open_external", { url: `${state.boot.storeUrl}/apps/${d.slug}` }));
  page.querySelectorAll("[data-file]").forEach((b) => b.addEventListener("click", () => installApp(d.slug, d.name, b.dataset.file)));
  page.querySelectorAll(".shot").forEach((s) => s.addEventListener("click", () => lightbox(d.screenshots, Number(s.dataset.shot))));
  wireRate(page, d);
  wireShelves(page);
  hydrate(page);
}

const fact = (ic, label, value) => (value ? `<div class="fact"><small>${icon(ic)}${esc(label)}</small><span>${esc(value)}</span></div>` : "");

/** Where an app runs, each platform with its logo. */
function platformsFact(files) {
  const seen = new Map();
  for (const f of files) if (!seen.has(platformLabel(f))) seen.set(platformLabel(f), f.os);
  if (!seen.size) return "";
  return `<div class="fact"><small>${icon("monitor")}Available for</small><span class="platform-list">${[...seen].map(([label, os]) =>
    `<span>${icon(osIcon(os))}${esc(label)}</span>`).join("")}</span></div>`;
}

function filesTable(d, release) {
  return `<table class="files"><thead><tr><th>File</th><th>For</th><th>Size</th><th></th></tr></thead><tbody>${release.files.map((f) => `
    <tr class="${f.id === d.match?.id ? "mine" : ""}"><td class="mono selectable">${esc(f.fileName)}${f.id === d.match?.id ? ` <span class="tag accent">Your computer</span>` : ""}</td>
    <td><span class="platform">${icon(osIcon(f.os))}${esc(platformLabel(f))}</span></td><td>${bytes(f.size)}</td>
    <td><button class="btn subtle" data-file="${esc(f.id)}">${icon("download")} Install</button></td></tr>`).join("")}</tbody></table>`;
}

function rateForm(d, signedIn, samples) {
  if (samples) return `<p class="muted" style="margin:0">Connect to your store to rate apps and write reviews.</p>`;
  if (!signedIn) return `<p class="muted" style="margin:0 0 10px">Sign in to rate ${esc(d.name)} and write a review.</p><button class="btn" data-action="sign-in">${icon("log-in")} Sign in</button>`;
  const mine = d.myReview;
  return `<b style="display:block;margin-bottom:8px">${mine ? "Your review" : `Rate ${esc(d.name)}`}</b>
    <div class="star-pick" id="pick">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}" class="${mine && mine.rating >= n ? "on" : ""}" aria-label="${n} stars">${icon("star")}</button>`).join("")}</div>
    <textarea class="input" id="review-body" placeholder="What do you like, and what could be better? (optional)" style="margin-top:10px">${esc(mine?.body ?? "")}</textarea>
    <div style="display:flex;justify-content:flex-end;margin-top:10px"><button class="btn primary" id="post-review" ${mine ? "" : "disabled"}>${mine ? "Update review" : "Post review"}</button></div>`;
}

function wireRate(page, d) {
  const pick = page.querySelector("#pick");
  if (!pick) return;
  let rating = d.myReview?.rating ?? 0;
  const paint = (n) => pick.querySelectorAll("button").forEach((b) => b.classList.toggle("on", Number(b.dataset.n) <= n));
  pick.querySelectorAll("button").forEach((b) => {
    b.onmouseenter = () => paint(Number(b.dataset.n));
    b.onclick = () => { rating = Number(b.dataset.n); paint(rating); page.querySelector("#post-review").disabled = false; };
  });
  pick.onmouseleave = () => paint(rating);
  page.querySelector("#post-review").onclick = async (e) => {
    e.target.disabled = true;
    try {
      await invoke("submit_review", { slug: d.slug, rating, body: page.querySelector("#review-body").value });
      toast("ok", "Thanks for your review");
      detail(page, d.slug);
    } catch (err) {
      toast("err", "Couldn't post your review", String(err));
      e.target.disabled = false;
    }
  };
}

function reinstall(d) {
  const m = modal(`<h2>${esc(d.name)} is installed</h2>
    <p>Version ${esc(state.installed.get(d.slug)?.version ?? "")} was installed ${timeAgo(state.installed.get(d.slug)?.installedAt)}. You can install it again, for example to repair it.</p>
    <div class="foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="again">${icon("refresh-cw")} Install again</button></div>`);
  m.el.querySelector("#again").onclick = () => { m.close(); installApp(d.slug, d.name); };
}

function uninstall(d) {
  const m = modal(`<h2>Uninstall ${esc(d.name)}?</h2>
    <p>It's removed from this computer. ${state.boot?.os === "macos" ? "The app goes to the Trash." : "Your system may ask for permission first."} Settings it saved elsewhere may stay.</p>
    <div class="foot"><button class="btn" data-close>Cancel</button><button class="btn primary danger-fill" id="go">${icon("trash-2")} Uninstall</button></div>`);
  const go = m.el.querySelector("#go");
  go.onclick = async () => {
    go.disabled = true;
    go.innerHTML = `<span class="spinner"></span> Uninstalling…`;
    try {
      await invoke("uninstall_app", { slug: d.slug });
      m.close();
      await loadInstalled();
      refreshButtons(d.slug);
      toast("ok", `${d.name} was uninstalled`);
    } catch (e) {
      m.close();
      toast("err", `Couldn't uninstall ${d.name}`, String(e));
    }
  };
}

function lightbox(shots, start) {
  let i = start;
  const m = modal(`<div class="lightbox"><div class="shot-big" data-media="${esc(shots[i].url)}" style="position:relative;aspect-ratio:16/9;border-radius:14px;overflow:hidden;background:#000"></div>
    <div style="display:flex;justify-content:center;gap:10px;margin-top:14px">
      <button class="btn" id="lb-prev">${icon("chevron-left")}</button><span class="btn subtle" style="color:#fff" id="lb-n">${i + 1} / ${shots.length}</span><button class="btn" id="lb-next">${icon("chevron-right")}</button><button class="btn" data-close>${icon("x")}</button>
    </div></div>`, { wide: true });
  const box = m.el.querySelector(".shot-big");
  const show = (to) => {
    i = (to + shots.length) % shots.length;
    box.innerHTML = "";
    box.dataset.media = shots[i].url;
    delete box.dataset.seen;
    hydrate(m.el);
    m.el.querySelector("#lb-n").textContent = `${i + 1} / ${shots.length}`;
  };
  box.querySelectorAll("img").forEach((img) => (img.style.objectFit = "contain"));
  m.el.querySelector("#lb-prev").onclick = () => show(i - 1);
  m.el.querySelector("#lb-next").onclick = () => show(i + 1);
}

/* ---------------- Library ---------------- */

export async function library(page, params) {
  await loadInstalled();
  const tab = params.get("tab") === "updates" ? "updates" : "all";
  const all = await catalogue().catch(() => []);
  const items = [...state.installed.values()].map((i) => ({ i, app: all.find((a) => a.slug === i.slug) ?? { slug: i.slug, name: i.name, type: "generic", match: true } }));
  const updates = items.filter((x) => state.updates.has(x.i.slug));
  const shown = tab === "updates" ? updates : items;
  const how = { installed: "Installed", "installed-restart": "Installed, restart needed", opened: "Opened in the system installer", saved: "Saved to downloads", sample: "Sample, nothing was run" };

  page.innerHTML = `
    <div class="page-head">
      <div><h1>Library</h1><p>Apps you installed with Kofra Desktop on this computer.</p></div>
      <div class="actions">
        <button class="btn subtle" id="folder">${icon("folder-open")} Downloads folder</button>
        <button class="btn" id="check">${icon("refresh-cw")} Check for updates</button>
        ${updates.length > 1 ? `<button class="btn primary" id="all">${icon("download")} Update all (${updates.length})</button>` : ""}
      </div>
    </div>
    <div class="tabs"><button class="${tab === "all" ? "on" : ""}" data-tab="all">All apps (${items.length})</button><button class="${tab === "updates" ? "on" : ""}" data-tab="updates">Updates (${updates.length})</button></div>
    ${shown.length ? `<div class="lib">${shown.map(({ i, app }, n) => {
      const u = state.updates.get(i.slug);
      return `<div class="lib-row" style="animation-delay:${n * 30}ms">
        <span data-href="#/app/${esc(i.slug)}">${appIcon(app)}</span>
        <div><b data-href="#/app/${esc(i.slug)}">${esc(app.name ?? i.name)}</b><div class="faint small">${esc(app.publisher ?? "")}${app.publisher ? " · " : ""}${esc(how[i.method] ?? i.method)} ${timeAgo(i.installedAt)}</div></div>
        <div class="ver">${u ? `${esc(i.version)} <span class="arrow">→ ${esc(u.to)}</span>` : `Version ${esc(i.version)}`}</div>
        <div class="actions">${u ? getButton(app) : `<span class="tag ok">${icon("check")} Up to date</span>`}
          <button class="icon-btn" data-forget="${esc(i.slug)}" data-name="${esc(i.name)}" title="Remove from list">${icon("trash")}</button></div>
      </div>`;
    }).join("")}</div>` : `<div class="empty"><div class="art">${icon(tab === "updates" ? "circle-check" : "library")}</div>
      <h3>${tab === "updates" ? "Everything is up to date" : "Nothing installed yet"}</h3>
      <p>${tab === "updates" ? "Kofra checks for updates when it starts and every six hours." : "Apps you install from the store show up here, with their updates."}</p>
      ${tab === "updates" ? "" : `<a class="btn primary" href="#/">${icon("store")} Explore the store</a>`}</div>`}`;

  page.querySelectorAll("[data-tab]").forEach((b) => (b.onclick = () => (location.hash = b.dataset.tab === "all" ? "#/library" : "#/library?tab=updates")));
  page.querySelector("#folder").onclick = () => invoke("open_downloads").catch((e) => toast("err", "Couldn't open the folder", String(e)));
  page.querySelector("#check").onclick = async (e) => {
    e.currentTarget.disabled = true;
    try {
      const list = await invoke("check_updates");
      toast("info", list.length ? `${plural(list.length, "update")} available` : "Everything is up to date");
    } catch (err) { toast("err", "Couldn't check for updates", String(err)); }
    library(page, params);
  };
  page.querySelector("#all")?.addEventListener("click", async () => {
    for (const { i, app } of updates) await installApp(i.slug, app.name ?? i.name);
    library(page, params);
  });
  page.querySelectorAll("[data-forget]").forEach((b) => (b.onclick = () => {
    const m = modal(`<h2>Remove ${esc(b.dataset.name)} from the list?</h2><p>Kofra stops tracking it and won't offer its updates. This doesn't uninstall the app from your computer.</p>
      <div class="foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="yes">Remove from list</button></div>`);
    m.el.querySelector("#yes").onclick = async () => {
      m.close();
      await invoke("forget", { slug: b.dataset.forget });
      state.updates.delete(b.dataset.forget);
      updateBadge();
      library(page, params);
    };
  }));
  hydrate(page);
}

/* ---------------- Settings ---------------- */

export function settings(page, { signIn, signOut, changeStore }) {
  const b = state.boot;
  const appearance = b.appearance ?? "system";
  page.innerHTML = `
    <div class="page-head"><div><h1>Settings</h1></div></div>
    <div class="settings">
      <h3>Store</h3>
      <div class="setting">${icon("store")}<div class="body"><b>${esc(b.mode === "samples" ? "Sample apps" : state.store?.name ?? "Your store")}</b><small>${esc(b.storeUrl ?? "Not connected to a store: you're looking at sample apps.")}</small></div>
        <button class="btn" id="change">${b.mode === "samples" ? "Connect a store" : "Change store"}</button></div>
      ${b.mode === "store" ? `<div class="setting">${icon("user")}<div class="body"><b>${b.user ? esc(b.user.name || b.user.email) : "Not signed in"}</b><small>${b.user ? `${esc(b.user.email)} · ${esc(b.user.role)}. Publishing${b.user.console ? ", reviews and store admin happen" : " happens"} on the store's website.` : "Sign in to see apps shared with you and to rate apps."}</small></div>
        ${b.user ? `<button class="btn" id="out">${icon("log-out")} Sign out</button>` : `<button class="btn primary" id="in">${icon("log-in")} Sign in</button>`}</div>` : ""}

      <h3>Appearance</h3>
      <div class="setting">${icon("palette")}<div class="body"><b>App theme</b><small>Follow your system, or choose light or dark.</small></div>
        <div class="seg" id="seg">${[["system", "monitor", "System"], ["light", "sun", "Light"], ["dark", "moon", "Dark"]].map(([k, ic, l]) => `<button data-mode="${k}" class="${appearance === k ? "on" : ""}">${icon(ic)} ${l}</button>`).join("")}</div></div>

      <h3>Updates</h3>
      <div class="setting">${icon("refresh-cw")}<div class="body"><b>App updates</b><small>Kofra checks for updates to your apps when it starts and every six hours, and keeps running in the system tray when you close the window.</small></div>
        <a class="btn" href="#/library?tab=updates">View updates</a></div>
      ${b.selfUpdate && b.mode === "store" ? `<div class="setting">${icon("download")}<div class="body"><b>Kofra Desktop updates</b><small>New versions of Kofra Desktop come through your store. Each one is signed, and Kofra checks the signature before installing it.</small></div>
        <button class="btn" id="self-check">Check now</button></div>` : ""}
      <div class="setting">${icon("shield-check")}<div class="body"><b>Downloads are verified</b><small>Every file's size and SHA-256 are checked against the store while it downloads. A file that doesn't match is deleted and never opened.</small></div></div>

      <h3>About</h3>
      <div class="setting">${icon("info")}<div class="body"><b>Kofra Desktop ${esc(b.version)}</b><small>${esc(platformLabel({ os: b.os, arch: b.arch }))} · Open source under the MIT licence</small></div>
        <button class="btn subtle" id="docs">${icon("external-link")} Documentation</button></div>
      <div class="setting">${icon(osIcon("linux"))}<div class="body"><b>Platform logos</b><small>Shapes from Font Awesome Free (CC BY 4.0). The Android robot is reproduced or modified from work created and shared by Google and used according to terms described in the Creative Commons 3.0 Attribution License. Tux is by Larry Ewing, drawn with The GIMP. Windows, Apple, macOS, iOS, Android and Python are trademarks of their owners.</small></div></div>
    </div>`;
  page.querySelector("#change").onclick = changeStore;
  page.querySelector("#self-check")?.addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    const u = await invoke("self_update_check").catch(() => null);
    e.currentTarget.disabled = false;
    if (!u) toast("ok", `Kofra Desktop ${b.version} is the latest version`);
  });
  page.querySelector("#in")?.addEventListener("click", signIn);
  page.querySelector("#out")?.addEventListener("click", signOut);
  page.querySelector("#docs").onclick = () => invoke("open_external", { url: "https://vineetjk.github.io/kofra/use/desktop" });
  page.querySelectorAll("#seg button").forEach((btn) => (btn.onclick = async () => {
    await invoke("set_appearance", { appearance: btn.dataset.mode });
    state.boot.appearance = btn.dataset.mode;
    document.dispatchEvent(new CustomEvent("appearance"));
    settings(page, { signIn, signOut, changeStore });
  }));
}

export { refreshButtons, APP_TYPES };
