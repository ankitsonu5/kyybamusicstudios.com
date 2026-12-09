/** Server-rendered legacy HTML. Content is first-party (migrated from our own WordPress). */
export function RawHtml({ html, as: Tag = "div", className }: { html: string; as?: "div" | "main"; className?: string }) {
  return <Tag className={className} dangerouslySetInnerHTML={{ __html: html }} />;
}
