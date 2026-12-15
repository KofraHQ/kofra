import { crateMark, desktop, esc, icon, storeOrigin, toast } from "/assets/ui.js";

export async function render(view, ctx) {
  ctx.setTitle("Kofra Desktop");
  ctx.setCrumbs([["Kofra Desktop"]]);
  const url = ctx.store.desktopUrl;
  const info = desktop ? await desktop.info() : null;
  view.innerHTML = `
    <div class="desktop-hero">
      <div class="desktop-hero-mark">${crateMark}</div>
      <div>
        <h1>Kofra Desktop</h1>
        <p>The ${esc(ctx.store.name)} store as an app on your computer. Install apps in one click, keep them up to date, and see what's installed — without hunting for the right file.</p>
        ${desktop ? `<p class="alert alert-success" style="display:inline-flex">${icon("circle-check")}<span>You're using Kofra Desktop ${esc(info?.version ?? "")}.</span></p>` : `
        <div class="desktop-downloads">
          <a class="btn btn-primary btn-lg" href="${esc(url)}" target="_blank" rel="noopener">${icon("monitor")}<span>Windows</span></a>
          <a class="btn btn-secondary btn-lg" href="${esc(url)}" target="_blank" rel="noopener">${icon("terminal")}<span>Linux (.deb, AppImage)</span></a>
          <a class="btn btn-secondary btn-lg" href="${esc(url)}" target="_blank" rel="noopener">${icon("laptop")}<span>macOS</span></a>
        </div>`}
      </div>
    </div>
    <div class="feature-grid">
      ${[
        ["download", "One-click installs", "Downloads the right build for your machine, checks its SHA-256, and runs the installer for you."],
        ["refresh-cw", "Updates", "Checks for new versions of the apps you installed and lets you update them together."],
        ["shield-check", "Verified files", "Every file is checked against the store's checksum before it runs. Tampered files are refused."],
        ["package", "What's installed", "See every app you installed from the store, with its version, in one place."],
      ].map(([ic, t, d]) => `<div class="card feature-tile"><span class="feature-ico">${icon(ic)}</span><b>${t}</b><p>${d}</p></div>`).join("")}
    </div>
    <section class="card panel" style="margin-top:var(--s-8)">
      <div class="panel-head"><h2>Connect it to this store</h2><p>When Kofra Desktop asks for your store's address, use:</p></div>
      <div class="key-row"><code>${esc(storeOrigin)}</code><button class="btn btn-secondary btn-sm" type="button" data-copy>${icon("copy")}<span>Copy</span></button></div>
      <p class="help">Then sign in with the same account you use here${ctx.store.requireSignIn ? "" : " (or browse without signing in)"}.</p>
    </section>`;
  view.querySelector("[data-copy]").addEventListener("click", () => navigator.clipboard.writeText(storeOrigin).then(() => toast("Address copied")));
}
