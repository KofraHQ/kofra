import { APP_TYPES } from "/assets/types.js";

const status = await fetch("/api/v1/setup/status").then((r) => r.json());
if (status.setupRequired) {
  location.replace("/setup");
  await new Promise(() => {});
}

const store = await fetch("/api/v1/store").then((r) => r.json());
document.title = store.name;
document.getElementById("store-name").textContent = store.name;
if (store.tagline) document.getElementById("hero-tagline").textContent = store.tagline;
document.getElementById("hero-title").textContent = `Welcome to ${store.name}`;
document.getElementById("footer").hidden = !store.poweredByFooter;

const types = store.enabledAppTypes.map((id) => ({ id, ...(APP_TYPES[id] ?? { label: id, icon: "▣", hint: "" }) }));

const chips = document.getElementById("chips");
for (const t of [{ id: "all", label: "All" }, ...types]) {
  const b = document.createElement("button");
  b.className = "chip";
  b.textContent = t.label;
  b.setAttribute("aria-pressed", String(t.id === "all"));
  b.onclick = () => chips.querySelectorAll(".chip").forEach((c) => c.setAttribute("aria-pressed", String(c === b)));
  chips.append(b);
}

const grid = document.getElementById("types-grid");
for (const t of types) {
  const card = document.createElement("div");
  card.className = "card type-card";
  card.innerHTML = `<div class="ico" aria-hidden="true"></div><div><h3></h3><p class="muted"></p></div>`;
  card.querySelector(".ico").textContent = t.icon;
  card.querySelector("h3").textContent = t.label;
  card.querySelector("p").textContent = t.hint;
  grid.append(card);
}
document.getElementById("type-count").textContent = `${types.length} app types`;
