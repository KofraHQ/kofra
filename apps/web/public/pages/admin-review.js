import { OS, api, bytes, emptyState, esc, icon, platformLabel, timeAgo, toast, typeOf } from "/assets/ui.js";

export async function render(view, ctx) {
  ctx.setTitle("Review queue");
  ctx.setCrumbs([["Admin"], ["Review queue"]]);
  const { items } = await api("/api/v1/releases?state=in_review");
  view.innerHTML = `
    <div class="page-head"><div><h1>Review queue</h1>
      <p>Releases waiting for approval. Check the files and notes, then publish or send back with a reason.</p></div></div>
    <div id="queue">${items.length ? items.map(card).join("") : `<div class="card">${emptyState("clipboard-check", "Nothing to review", "New releases that need approval will appear here.")}</div>`}</div>
    <dialog class="modal" id="reject-dialog">
      <form method="dialog" id="reject-form">
        <h2>Send back</h2><p class="text-muted">The publisher sees this note on their app's page.</p>
        <div class="field"><label class="label" for="note">Reason</label><textarea class="input textarea" id="note" name="note" rows="3" required maxlength="1000" placeholder="e.g. The installer isn't signed"></textarea></div>
        <div class="form-actions"><button class="btn btn-ghost" value="cancel" formnovalidate>Cancel</button><button class="btn btn-primary" value="ok">Send back</button></div>
      </form>
    </dialog>`;
  const dialog = view.querySelector("#reject-dialog");
  let rejecting = null;

  view.querySelector("#queue").addEventListener("click", async (e) => {
    const approve = e.target.closest("[data-approve]")?.dataset.approve;
    const reject = e.target.closest("[data-reject]")?.dataset.reject;
    if (approve) {
      await api(`/api/v1/releases/${approve}/approve`, { method: "POST" });
      toast("Published");
      done(approve);
    }
    if (reject) {
      rejecting = reject;
      dialog.querySelector("#note").value = "";
      dialog.showModal();
    }
  });
  dialog.addEventListener("close", async () => {
    if (dialog.returnValue !== "ok" || !rejecting) return;
    const note = dialog.querySelector("#note").value.trim();
    if (!note) return;
    await api(`/api/v1/releases/${rejecting}/reject`, { method: "POST", body: { note } });
    toast("Sent back to the publisher");
    done(rejecting);
  });

  function done(id) {
    view.querySelector(`[data-release="${id}"]`)?.remove();
    ctx.refreshCounts();
    if (!view.querySelector("[data-release]")) view.querySelector("#queue").innerHTML = `<div class="card">${emptyState("clipboard-check", "Nothing to review", "You're all caught up.")}</div>`;
  }
}

function card(r) {
  const t = typeOf(r.type);
  return `<article class="card review-card" data-release="${r.id}">
    <header>
      <span class="app-tile" data-tone="${t.tone}">${icon(t.icon)}</span>
      <div><h2><a href="/apps/${esc(r.slug)}" data-link>${esc(r.name)}</a> <span class="mono text-muted">${esc(r.version)}</span>
        ${r.firstRelease ? `<span class="badge badge-brand">First release</span>` : ""}${r.channel !== "stable" ? ` <span class="badge badge-info">${esc(r.channel)}</span>` : ""}</h2>
        <p class="text-muted">From ${esc(r.createdBy ?? "unknown")} via ${esc(r.source)} · ${esc(timeAgo(r.createdAt))}</p></div>
      <div class="review-actions"><button class="btn btn-secondary" type="button" data-reject="${r.id}">Send back</button>
        <button class="btn btn-primary" type="button" data-approve="${r.id}">${icon("check")}<span>Approve and publish</span></button></div>
    </header>
    ${r.notes ? `<p class="review-notes">${esc(r.notes)}</p>` : ""}
    <ul class="files">${(r.files ?? []).map((f) => `<li><a href="/download/${f.id}" download>${icon((OS[f.os] ?? OS.any).icon, "icon-sm")}<span class="file-name">${esc(f.fileName)}</span></a>
      <span class="text-muted">${esc(platformLabel(f))} · ${bytes(f.size)}</span><code class="sha" title="${esc(f.sha256)}">sha256 ${esc(f.sha256.slice(0, 16))}…</code></li>`).join("")}</ul>
  </article>`;
}
