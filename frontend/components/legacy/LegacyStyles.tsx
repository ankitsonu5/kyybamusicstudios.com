import { getInlineStyle } from "@/lib/content";

/**
 * Renders WordPress stylesheets in their original order. React 19 hoists
 * <link precedence> / <style href precedence> into <head> and de-duplicates
 * them across pages.
 */
export async function LegacyStyles({ styles }: { styles: string[] }) {
  const items = await Promise.all(
    styles.map(async (s) => (s.startsWith("inline:") ? { kind: "inline" as const, id: s.slice(7), css: await getInlineStyle(s.slice(7)) } : { kind: "link" as const, href: s })),
  );
  return (
    <>
      {items.map((it) =>
        it.kind === "link" ? (
          <link key={it.href} rel="stylesheet" href={it.href} precedence="wp" />
        ) : (
          <style key={it.id} href={`wp-inline-${it.id}`} precedence="wp">
            {it.css}
          </style>
        ),
      )}
    </>
  );
}
