import test from "node:test";
import assert from "node:assert/strict";
import { DOMParser } from "linkedom";
import { sanitizeBlurb } from "../query.js";

const sanitize = (html) => sanitizeBlurb(html, DOMParser);

test("null and undefined blurbs pass through as null", () => {
  assert.equal(sanitize(null), null);
  assert.equal(sanitize(undefined), null);
  assert.equal(sanitize(""), "");
});

test("allowed tags survive with attributes stripped", () => {
  assert.equal(sanitize("<p>a</p>"), "<p>a</p>");
  assert.equal(
    sanitize('<p class="description">Hello <em>world</em></p>'),
    "<p>Hello <em>world</em></p>",
  );
  assert.equal(
    sanitize("<h3>T</h3><ul><li>a</li><li>b</li></ul>"),
    "<h3>T</h3><ul><li>a</li><li>b</li></ul>",
  );
  assert.equal(
    sanitize("<blockquote>q</blockquote><p>x<br>y</p><hr>"),
    "<blockquote>q</blockquote><p>x<br>y</p><hr>",
  );
  assert.equal(
    sanitize("<strong>s</strong> plain"),
    "<strong>s</strong> plain",
  );
  assert.equal(sanitize("<ol><li>1</li></ol>"), "<ol><li>1</li></ol>");
  assert.equal(
    sanitize("<p>A <i>quick</i> <b>brown</b> fox</p>"),
    "<p>A <i>quick</i> <b>brown</b> fox</p>",
  );
  assert.equal(sanitize('<i class="x">kept</i>'), "<i>kept</i>");
});

test("a hrefs are limited to http, https, mailto", () => {
  assert.equal(
    sanitize('<a href="https://example.com/x">x</a>'),
    '<a href="https://example.com/x">x</a>',
  );
  assert.equal(
    sanitize('<a href="http://example.com/x">x</a>'),
    '<a href="http://example.com/x">x</a>',
  );
  assert.equal(
    sanitize('<a href="mailto:a@b.example">x</a>'),
    '<a href="mailto:a@b.example">x</a>',
  );
  assert.equal(
    sanitize(
      '<a href="https://example.com/x" target="_blank" onclick="p()">x</a>',
    ),
    '<a href="https://example.com/x">x</a>',
  );
  assert.equal(sanitize('<a href="javascript:alert(1)">x</a>'), "<a>x</a>");
  assert.equal(sanitize('<a href="JavaScript:alert(1)">x</a>'), "<a>x</a>");
  assert.equal(sanitize('<a href="  javascript:alert(1)">x</a>'), "<a>x</a>");
  assert.equal(sanitize('<a href="java\tscript:alert(1)">x</a>'), "<a>x</a>");
  assert.equal(sanitize('<a href="data:text/html;base64,x">x</a>'), "<a>x</a>");
  assert.equal(sanitize('<a href="vbscript:x">x</a>'), "<a>x</a>");
  assert.equal(sanitize('<a href="/relative/page">x</a>'), "<a>x</a>");
  assert.equal(sanitize('<a href="//evil.example/x">x</a>'), "<a>x</a>");
  assert.equal(sanitize('<a name="anchor">x</a>'), "<a>x</a>");
});

test("dangerous elements drop with their content", () => {
  assert.equal(
    sanitize('<iframe src="https://evil.example"></iframe>after'),
    "after",
  );
  assert.equal(sanitize("<script>alert(1)</script>ok"), "ok");
  assert.equal(sanitize("<style>p{color:red}</style>ok"), "ok");
  assert.equal(sanitize('<img src="x" onerror="alert(1)">'), "");
  assert.equal(
    sanitize("<form><input><button>b</button><p>t</p></form>"),
    "<p>t</p>",
  );
  assert.equal(sanitize('<object data="x"></object><p>t</p>'), "<p>t</p>");
  assert.equal(sanitize('<embed src="x">t'), "t");
  assert.equal(sanitize("<svg><circle/></svg>t"), "t");
});

test("svg and mathml foreign content drops with its script source", () => {
  // SVG/MathML elements report lowercase tag names in HTML documents;
  // the sanitizer must drop them with content, not unwrap them.
  assert.equal(sanitize("<svg><script>alert(1)</script></svg>after"), "after");
  assert.equal(
    sanitize("<math><script>alert(1)</script></math>after"),
    "after",
  );
  assert.equal(
    sanitize("<svg><foreignObject><p>kept</p></foreignObject></svg>t"),
    "t",
  );
});

test("benign wrappers unwrap, keeping their text", () => {
  assert.equal(sanitize("<div><p>t</p></div>"), "<p>t</p>");
  assert.equal(sanitize("<span>text</span>"), "text");
  assert.equal(sanitize("<table><tr><td>cell</td></tr></table>"), "cell");
});

test("comments are removed", () => {
  assert.equal(sanitize("<p>a<!-- hidden -->b</p>"), "<p>ab</p>");
});

test("nesting is handled recursively", () => {
  assert.equal(
    sanitize("<div><div><em>deep</em></div></div>"),
    "<em>deep</em>",
  );
  assert.equal(sanitize("<p><script>s</script>text</p>"), "<p>text</p>");
  assert.equal(
    sanitize('<a href="https://x.example"><script>s</script>link</a>'),
    '<a href="https://x.example">link</a>',
  );
  assert.equal(sanitize('<div><iframe src="x"></iframe>kept</div>'), "kept");
  assert.equal(
    sanitize("<p><span><strong>a</strong><b>b</b></span></p>"),
    "<p><strong>a</strong><b>b</b></p>",
  );
});

test("plain text survives with entities escaped", () => {
  assert.equal(sanitize("just text"), "just text");
  assert.equal(sanitize("5 < 6 & 7 > 2"), "5 &lt; 6 &amp; 7 &gt; 2");
});

test("calibre blurb shapes", () => {
  assert.equal(
    sanitize('<p class="description">A <em>great</em> book &amp; more</p>'),
    "<p>A <em>great</em> book &amp; more</p>",
  );
  assert.equal(
    sanitize('<div class="description">Wrapped<br/>break</div>'),
    "Wrapped<br>break",
  );
});
