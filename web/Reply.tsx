import { compiler } from "markdown-to-jsx";
import { memo, type ComponentProps } from "react";

function Link({ href, children, title }: ComponentProps<"a">) {
  if (!href || !/^(https?:\/\/|mailto:)/i.test(href)) return children;
  return (
    <a href={href} title={title} target="_blank" rel="noopener noreferrer">
      {children}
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
