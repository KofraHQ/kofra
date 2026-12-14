import { api, date, esc, icon, toast } from "/assets/ui.js";

/* A member applies for developer access here; an admin decides on the Developer requests page. */

export async function render(view, ctx) {
  ctx.setTitle("Developer access");
  ctx.setCrumbs([["Developer access"]]);
  await draw();

  async function draw() {
    const mine = await api("/api/v1/developer-requests/mine");
    const r = mine.request;
    let body;
    if (mine.role !== "member") {
      body = `<div class="alert alert-success">${icon("circle-check")}<div><b>You have developer access.</b>
        <p>You can publish apps and upload releases.</p><a class="btn btn-primary btn-sm" href="/publish" data-link>${icon("upload")}<span>Publish an app</span></a></div></div>`;
    } else if (r?.status === "pending") {
      body = `<div class="alert alert-info">${icon("clock")}<div><b>Your application is with the admins.</b>
        <p>Sent ${esc(date(r.createdAt))}. You'll get an email when it's decided, if the store has email set up. You'll see it here either way.</p>
        <blockquote class="quote">${esc(r.reason)}</blockquote>
        <button class="btn btn-secondary btn-sm" type="button" data-withdraw>Withdraw application</button></div></div>`;
    } else {
      body = `${r?.status === "rejected" ? `<div class="alert alert-warning">${icon("triangle-alert")}<div><b>Your last application wasn't approved.</b>
          <p>${esc(r.decisionNote || "No reason was given.")}</p><p class="text-muted">You can apply again.</p></div></div>` : ""}
        <form id="apply" class="card panel" novalidate>
          <div class="field"><label class="label" for="reason">What would you like to publish?</label>
            <textarea class="input textarea" id="reason" name="reason" rows="5" required minlength="10" maxlength="1000" placeholder="e.g. I maintain our lab's firmware flashing tool and want to release new versions here"></textarea>
            <p class="help">A few sentences are enough. An admin reads this before deciding.</p></div>
          <div id="msg" role="alert"></div>
          <div class="form-actions"><button class="btn btn-primary" type="submit">Apply for developer access</button></div>
        </form>`;
    }
    view.innerHTML = `
      <div class="narrow">
        <div class="page-head"><div><h1>Developer access</h1>
          <p>Everyone can browse, download and review apps. Publishing is for developers an admin has approved.</p></div></div>
        ${body}
      </div>`;
    view.querySelector("[data-withdraw]")?.addEventListener("click", async () => {
      await api("/api/v1/developer-requests/mine", { method: "DELETE" });
      toast("Application withdrawn");
      draw();
    });
    const form = view.querySelector("#apply");
    form?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const msg = view.querySelector("#msg");
      if (form.reason.value.trim().length < 10) return (msg.innerHTML = `<p class="field-error">${icon("triangle-alert")}<span>Tell us a little more (at least 10 characters).</span></p>`);
      try {
        await api("/api/v1/developer-requests", { method: "POST", body: { reason: form.reason.value.trim() } });
        toast("Application sent");
        draw();
      } catch (err) {
        msg.innerHTML = `<p class="field-error">${icon("triangle-alert")}<span></span></p>`;
        msg.querySelector("span").textContent = err.detailText || err.message;
      }
    });
  }
}
