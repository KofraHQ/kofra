const form = document.getElementById("form");
const preview = document.getElementById("preview");
const msg = document.getElementById("msg");
const nextBtn = document.getElementById("next");
const backBtn = document.getElementById("back");
const sections = [...form.querySelectorAll("section[data-step]")];
let step = 1;

const status = await fetch("/api/v1/setup/status").then((r) => r.json());
if (!status.setupRequired) {
  location.replace("/");
  await new Promise(() => {});
}

const params = new URLSearchParams(location.search);
if (params.get("token")) {
  form.token.value = params.get("token");
  history.replaceState(null, "", "/setup");
}

/* ---------- colour helpers (same maths as @kofra/theme) ---------- */
const hex = (h) => /^#[0-9a-f]{6}$/i.test(h);
const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const lum = (h) => {
  const [r, g, b] = rgb(h).map((v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const mix = (a, b, w) => "#" + rgb(a).map((v, i) => Math.round(v + (rgb(b)[i] - v) * w).toString(16).padStart(2, "0")).join("");

const PRESETS = [
  { name: "Kofra", primary: "#172033", accent: "#D97706" },
  { name: "Forest", primary: "#14532D", accent: "#B45309" },
  { name: "Ocean", primary: "#0C4A6E", accent: "#0E7490" },
  { name: "Plum", primary: "#4C1D95", accent: "#BE185D" },
  { name: "Graphite", primary: "#27272A", accent: "#2563EB" },
];
const presetBox = document.getElementById("presets");
for (const p of PRESETS) {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "preset";
  b.title = p.name;
  b.style.background = `linear-gradient(135deg, ${p.primary} 50%, ${p.accent} 50%)`;
  b.onclick = () => { setColor("primary", p.primary); setColor("accent", p.accent); render(); };
  presetBox.append(b);
}

function setColor(name, value) {
  form[name].value = value;
  form.querySelector(`[data-for="${name}"]`).value = value.toUpperCase();
}
setColor("primary", "#172033");
setColor("accent", "#D97706");

for (const t of form.querySelectorAll("[data-for]")) {
  t.addEventListener("input", () => { if (hex(t.value)) { form[t.dataset.for].value = t.value; render(); } });
}

function slugify(s) {
  return s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
}
let slugTouched = false;
form.slug.addEventListener("input", () => (slugTouched = true));

function theme() {
  return {
    colors: { primary: form.primary.value.toUpperCase(), accent: form.accent.value.toUpperCase() },
    mode: form.mode.value,
    radius: Number(form.radius.value),
  };
}

function render() {
  if (!slugTouched) form.slug.value = slugify(form.name.value);
  const name = form.name.value.trim() || "Your store";
  preview.querySelector('[data-bind="name"]').textContent = name;
  preview.querySelector('[data-bind="title"]').textContent = `Welcome to ${name}`;
  preview.querySelector('[data-bind="tagline"]').textContent = form.tagline.value.trim() || "Publish once, and everyone gets it.";

  const t = theme();
  const dark = t.mode === "dark" || (t.mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  const vars = dark
    ? { primary: mix(t.colors.primary, "#FFFFFF", 0.75), background: "#0A0E16", surface: "#1B212D", text: "#F5F7FA", muted: "#A7B0BE",
        bar: mix(t.colors.primary, "#000000", 0.45), "on-primary": "#0A0E16" }
    : { primary: t.colors.primary, background: "#FFFFFF", surface: "#F5F7FA", text: "#172033", muted: "#5B6472",
        bar: t.colors.primary, "on-primary": "#FFFFFF" };
  vars.accent = t.colors.accent;
  for (const [k, v] of Object.entries(vars)) preview.style.setProperty(`--kofra-color-${k}`, v);
  for (const [k, f] of [["sm", 0.5], ["md", 1], ["lg", 1.6]]) preview.style.setProperty(`--kofra-radius-${k}`, `${Math.round(t.radius * f)}px`);

  const btn = ratio("#FFFFFF", t.colors.primary);
  const acc = ratio(t.colors.accent, "#FFFFFF");
  const ok = (r, need) => (r >= need ? `<b>${r.toFixed(1)}:1</b> ✓` : `<b style="color:#B42318">${r.toFixed(1)}:1</b> too low`);
  document.getElementById("contrast").innerHTML = `Readability — buttons ${ok(btn, 4.5)} · accent ${ok(acc, 3)}`;
}
form.addEventListener("input", render);
render();

function show(n) {
  step = n;
  sections.forEach((s) => (s.hidden = Number(s.dataset.step) !== n));
  document.querySelectorAll(".steps span").forEach((s, i) => s.classList.toggle("on", i < n));
  backBtn.hidden = n === 1;
  nextBtn.textContent = n === 3 ? "Create store" : "Continue";
  msg.innerHTML = "";
  sections[n - 1].querySelector("input")?.focus();
}
backBtn.onclick = () => show(step - 1);

function error(text) {
  msg.innerHTML = `<div class="notice err"></div>`;
  msg.firstChild.textContent = text;
}

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const inputs = [...sections[step - 1].querySelectorAll("input[required], input[pattern], input[minlength]")];
  const bad = inputs.find((i) => !i.checkValidity());
  if (bad) { bad.focus(); return error(bad.validationMessage); }
  if (step < 3) return show(step + 1);

  nextBtn.disabled = true;
  nextBtn.textContent = "Creating…";
  const res = await fetch("/api/v1/setup", {
    method: "POST",
    headers: { "content-type": "application/json", "x-setup-token": form.token.value.trim() },
    body: JSON.stringify({
      admin: { email: form.email.value, password: form.password.value },
      store: { name: form.name.value.trim(), slug: form.slug.value || undefined, tagline: form.tagline.value.trim() || undefined },
      theme: theme(),
    }),
  });
  if (res.ok) return location.replace("/");
  const p = await res.json().catch(() => ({}));
  nextBtn.disabled = false;
  nextBtn.textContent = "Create store";
  error(p.title ?? "Something went wrong");
});
