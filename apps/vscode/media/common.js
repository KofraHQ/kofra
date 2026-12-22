// Shared helpers for the Kofra web views: elements, icons, the Kofra mark and number formats.
(function () {
  const SVG = "http://www.w3.org/2000/svg";
  const el = (tag, attrs = {}, ...kids) => {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "class") n.className = v;
      // The page's security policy refuses style attributes, so styles go through the DOM instead (which it allows).
      else if (k === "style") { for (const d of String(v).split(";")) { const i = d.indexOf(":"); if (i > 0) n.style.setProperty(d.slice(0, i).trim(), d.slice(i + 1).trim()); } }
      else if (k === "html") n.innerHTML = v;
      else if (k.startsWith("on")) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? "" : v);
    }
    for (const c of kids.flat(Infinity)) if (c != null && c !== false) n.append(c);
    return n;
  };
  const svg = (attrs, parts) => {
    const s = document.createElementNS(SVG, "svg");
    for (const [k, v] of Object.entries({ "aria-hidden": "true", focusable: "false", ...attrs })) s.setAttribute(k, v);
    for (const [tag, a] of parts) { const p = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(a)) p.setAttribute(k, v); s.append(p); }
    return s;
  };

  // Thin line icons on a 16px grid, a single 1px stroke at every size, drawn in the text colour so they follow every theme.
  const ICONS = {
    download: [["path", { d: "M8 2v8.5M4.5 7 8 10.5 11.5 7M3 13.5h10" }]],
    star: [["path", { d: "M8 2.2l1.7 3.5 3.8.55-2.75 2.7.65 3.8L8 10.95l-3.4 1.8.65-3.8L2.5 6.25l3.8-.55z", fill: "currentColor" }]],
    check: [["path", { d: "M3 8.5l3 3 7-7" }]],
    refresh: [["path", { d: "M13.5 8A5.5 5.5 0 1 1 11.89 4.11" }], ["path", { d: "M12.5 1.5v3h-3" }]],
    search: [["circle", { cx: "6.75", cy: "6.75", r: "4.25" }], ["path", { d: "M9.75 9.75 14 14" }]],
    arrowUp: [["path", { d: "M8 13.5V2.5M4 6.5l4-4 4 4" }]],
    external: [["path", { d: "M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" }]],
    copy: [["rect", { x: "5.5", y: "5.5", width: "8", height: "8", rx: "1" }], ["path", { d: "M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2" }]],
    clock: [["circle", { cx: "8", cy: "8", r: "5.5" }], ["path", { d: "M8 5v3l2 1.5" }]],
    warning: [["path", { d: "M7.13 2.6a1 1 0 0 1 1.74 0l5.5 9.9a1 1 0 0 1-.87 1.5H2.5a1 1 0 0 1-.87-1.5z" }], ["path", { d: "M8 6.5v3M8 11.5v.5" }]],
    plug: [["path", { d: "M6 1.5v3M10 1.5v3M4 4.5h8v2.5a4 4 0 0 1-8 0zM8 11v3.5" }]],
  };
  // The stroke width is set so every icon draws a 1px line, whatever its size.
  const icon = (name, size = 16) => svg({ class: "icon icon-" + name, viewBox: "0 0 16 16", width: size, height: size, fill: "none", stroke: "currentColor", "stroke-width": (16 / size).toFixed(3), "stroke-linecap": "round", "stroke-linejoin": "round" }, ICONS[name]);

  // The Kofra mark without a tile: an amber lid over two crates and a wave, drawn in the text colour.
  const mark = (size) => svg({ class: "kofra-mark", viewBox: "0 0 120 120", width: size, height: size }, [
    ["rect", { x: "22", y: "20", width: "76", height: "14", rx: "5", fill: "#F59E0B" }],
    ["rect", { x: "26", y: "38", width: "68", height: "22", rx: "6", fill: "currentColor" }],
    ["rect", { x: "26", y: "64", width: "68", height: "22", rx: "6", fill: "currentColor" }],
    ["path", { d: "M14 102q11.5-8 23 0t23 0t23 0t23 0", fill: "none", stroke: "currentColor", "stroke-width": "7", "stroke-linecap": "round" }],
  ]);

  // An extension's icon, or its initials on its own colour when it has none.
  const tile = (e, cls = "") => {
    const t = el("div", { class: "tile " + cls + (e.icon ? " has-img" : ""), style: `--tile:${e.color}`, "aria-hidden": "true" });
    if (e.icon) t.append(el("img", { src: e.icon, alt: "" })); else t.textContent = e.initials;
    return t;
  };

  const compact = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M" : n >= 1e3 ? (n / 1e3).toFixed(1).replace(/\.0$/, "") + "k" : String(n));
  const day = (s) => { const d = new Date(s); return isNaN(d) ? "" : d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }); };

  // The store's brand colour, for light and dark themes. High contrast themes keep VS Code's own colours (see ui.css).
  const applyBrand = (b) => {
    const root = document.documentElement.style;
    for (const [k, v] of Object.entries({ "--brand-light": b?.light, "--on-brand-light": b?.onLight, "--brand-hover-light": b?.hoverLight, "--brand-dark": b?.dark, "--on-brand-dark": b?.onDark, "--brand-hover-dark": b?.hoverDark })) {
      if (typeof v === "string" && /^#[0-9A-Fa-f]{6}$/.test(v)) root.setProperty(k, v); else root.removeProperty(k);
    }
  };

  window.kofra = { el, icon, mark, tile, compact, day, applyBrand };
})();
