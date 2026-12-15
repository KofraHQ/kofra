"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { render } = require("../src/markdown.js");

test("headings, emphasis, code, lists and links", () => {
  const html = render("# Title\n\nSome **bold**, _italic_ and `code`.\n\n- one\n- two\n\n1. first\n2. second\n\n[docs](https://example.com/docs)");
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<strong>bold<\/strong>/);
  assert.match(html, /<em>italic<\/em>/);
  assert.match(html, /<code>code<\/code>/);
  assert.match(html, /<ul><li>one<\/li><li>two<\/li><\/ul>/);
  assert.match(html, /<ol><li>first<\/li><li>second<\/li><\/ol>/);
  assert.match(html, /<a href="https:\/\/example.com\/docs" data-link="https:\/\/example.com\/docs">docs<\/a>/);
});

test("code blocks keep their text and nothing inside is interpreted", () => {
  const html = render("```js\nconst a = '<b>' + **x**;\n```");
  assert.equal(html, "<pre><code>const a = '&lt;b&gt;' + **x**;</code></pre>");
});

test("HTML, scripts and dangerous links in a README can't do anything", () => {
  const html = render('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[click](javascript:alert(1)) and [ok](http://a.example/x?y=1&z=2)\n\n[data](data:text/html;base64,AAAA)');
  assert.ok(!html.includes("<script"));
  assert.ok(!html.includes("<img"));
  
  assert.ok(!html.includes('href="data:'));
  assert.match(html, /href="http:\/\/a\.example\/x\?y=1&amp;z=2"/);
  assert.match(html, /<p>click\) and /);
  assert.ok(!/href="javascript/i.test(html));
});

test("images aren't loaded; their description is shown instead", () => {
  assert.equal(render("![Screenshot of the panel](https://example.com/a.png)"), '<p><span class="img-alt">Screenshot of the panel</span></p>');
  assert.equal(render("![](x.png)"), "<p></p>");
});

test("tables, quotes and rules", () => {
  assert.match(render("| a | b |\n| - | - |\n| 1 | 2 |"), /<table><thead><tr><th>a<\/th><th>b<\/th><\/tr><\/thead><tbody><tr><td>1<\/td><td>2<\/td><\/tr><\/tbody><\/table>/);
  assert.match(render("> quoted\n> text"), /<blockquote><p>quoted text<\/p>\n?<\/blockquote>/);
  assert.match(render("a\n\n---\n\nb"), /<hr>/);
});

test("huge input is cut off instead of freezing the view", () => {
  assert.ok(render("x".repeat(1_000_000), { maxChars: 1000 }).length < 1100);
});
