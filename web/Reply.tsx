import { compiler } from "markdown-to-jsx";
import { createContext, memo, useContext, type ComponentProps } from "react";

const InsideLink = createContext(false);

function Link({ href, children, title }: ComponentProps<"a">) {
  // A badge inside a link should use the outer destination.
  if (useContext(InsideLink) || !href) return children;
  const label = <InsideLink value={true}>{children}</InsideLink>;
  if (!/^(https?:\/\/|mailto:)/i.test(href)) {
    const scheme = /^([a-z][a-z\d+.-]*):/i.exec(href)?.[1];
    if (scheme && scheme.length > 1 && scheme.toLowerCase() !== "file") return children;
    return (
      <>
        {label} <code>{href}</code>
      </>
    );
  }
  return (
    <a href={href} title={title} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );
}

const overrides = {
  a: Link,
  // Never fetch a remote image just because a bot mentioned it.
  img: ({ src, alt }: ComponentProps<"img">) => <Link href={src}>{alt || "Image"}</Link>,
  // Ignore extra HTML attributes in code fence metadata.
  code: ({ children }: ComponentProps<"code">) => <code>{children}</code>,
  table: ({ children }: ComponentProps<"table">) => (
    <div className="overflow-x-auto rounded-xl border border-stone-200">
      <table>{children}</table>
    </div>
  ),
};

// Keep earlier replies intact while the latest one streams in.
export const Reply = memo(function Reply({ text }: { text: string }) {
  return (
    <div className="reply">
      {compiler(text, {
        wrapper: null,
        forceBlock: true,
        breaks: true,
        disableFrontmatter: true,
        disableParsingRawHTML: true,
        overrides,
      })}
    </div>
  );
});
