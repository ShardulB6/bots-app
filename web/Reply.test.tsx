import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { Reply } from "./Reply.tsx";

const render = (text: string) => renderToStaticMarkup(<Reply text={text} />);

it("formats summaries and keeps the full destination behind a readable link", () => {
  const html = render(
    "Found **3 messages**.\n\n- **Events:** [Invite](https://example.com/mail?id=1#inbox)\n- Updates",
  );
  expect(html).toContain("<strong>3 messages</strong>");
  expect(html).toContain("<ul><li><strong>Events:</strong>");
  expect(html).toContain('href="https://example.com/mail?id=1#inbox"');
  expect(html).toContain(">Invite</a></li><li>Updates</li></ul>");
});

it("keeps local file paths visible without turning them into browser links", () => {
  const html = render("[source](/home/me/web/main.tsx:42) and [doc](docs/a.md)");
  expect(html).toContain("source <code>/home/me/web/main.tsx:42</code>");
  expect(html).toContain("doc <code>docs/a.md</code>");
  expect(html).not.toContain("href=");
});

it("uses the outer link for a badge without loading its image", () => {
  const html = render("[![Build](https://example.com/badge.png)](https://example.com/build)");
  expect(html).toContain('href="https://example.com/build"');
  expect(html).toContain(">Build</a>");
  expect(html).not.toMatch(/badge.png|<img/);
});

it("preserves code as literal text while the closing fence is still streaming", () => {
  const html = render("Run `test`\n\n```html\n<b>**example**</b>");
  expect(html).toContain("<code>test</code>");
  expect(html).toContain("<pre><code>&lt;b&gt;**example**&lt;/b&gt;</code></pre>");
});

it("keeps HTML inert, drops unsafe links and never loads images from replies", () => {
  const html = render(
    '<img src="x"> [bad](javascript:alert) ![Diagram](https://example.com/diagram.png)',
  );
  expect(html).toContain("&lt;img");
  expect(html).not.toMatch(/<img|javascript:|<link/);
  expect(html).toContain('href="https://example.com/diagram.png"');
  expect(html).toContain(">Diagram</a>");
});
