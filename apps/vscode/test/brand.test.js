"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { brandColors, contrast } = require("../src/brand.js");

test("a brand colour fills buttons readably in light and dark themes", () => {
  for (const c of ["#B45309", "#2563EB", "#FACC15", "#111111", "#7C3AED"]) {
    const b = brandColors(c);
    assert.equal(b.light, c.toUpperCase());
    assert.ok(contrast(b.light, b.onLight) >= 4.5, `${c} light`);
    assert.ok(contrast(b.dark, b.onDark) >= 4.5, `${c} dark`);
    // In dark themes the colour is lifted until it stands out from a dark background.
    assert.ok(contrast(b.dark, "#09090B") >= 4.5, `${c} against dark`);
  }
});

test("the store's own colour is kept in light themes, and lightened only as far as needed in dark ones", () => {
  const b = brandColors("#b45309");
  assert.equal(b.light, "#B45309");
  assert.notEqual(b.dark, "#FFFFFF");
  assert.equal(brandColors("#FACC15").dark, "#FACC15");
});

test("no colour, or something that isn't one, gives none", () => {
  for (const v of [undefined, null, "", "red", "#12345", "#1234567", "url(x)", 5]) assert.equal(brandColors(v), null);
});
