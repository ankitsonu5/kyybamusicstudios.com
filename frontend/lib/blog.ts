import "server-only";
import type { Category, Post } from "./cms-types";
import postTemplate from "@/content/templates/post.json";
import listingTemplate from "@/content/templates/listing.json";
import schemaTemplate from "@/content/templates/schema.json";
import {
  asMedia,
  mediaUrl,
  ROBOTS_INDEX,
  ROBOTS_NOINDEX,
  SITE,
  type PostCard,
} from "./cms";
import type { LegacyPage } from "./content";

// Renders blog posts and blog lists with the exact markup the WordPress theme
// produced, so they look the same as before and share its CSS and scripts.

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const ARROW = `<svg class="arrow" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"></path></svg>`;
const ARROW_UP = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" style="flex-shrink:0" aria-hidden="true"><path d="M7 17L17 7M9 7h8v8"></path></svg>`;
const SITE_NAME = "Kyyba Music Studios";

/** "Dec 8, 2026" — WordPress showed dates in the site's timezone (UTC). */
export const shortDate = (iso: string) =>
  new Date(iso).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
/** "2026-12-08T10:11:00+00:00", the format Rank Math used in schema/OG. */
const isoDate = (iso: string) =>
  new Date(iso).toISOString().replace(/\.\d{3}Z$/, "+00:00");

// ── Post body ───────────────────────────────────────────────────────────────

function faqHtml(faq: NonNullable<Post["faq"]>): string {
  if (!faq.length) return "";
  const items = faq
    .map(
      (
        f,
        i,
      ) => `<div id="faq-question-${esc(f.id ?? String(i))}" class="rank-math-list-item">
<h3 class="rank-math-question ">${esc(f.question)}</h3>
<div class="rank-math-answer ">
${f.answer
  .split(/\n{2,}/)
  .map((p) => `<p>${esc(p).replace(/\n/g, "<br>")}</p>`)
  .join("\n")}
</div>
</div>`,
    )
    .join("\n");
  return `\n<h2 class="wp-block-heading">Frequently Asked Questions</h2>\n<div id="rank-math-faq" class="rank-math-block">\n<div class="rank-math-list ">\n${items}\n</div>\n</div>\n`;
}

export function postBodyHtml(post: Post): string {
  // The post body is HTML (migrated posts keep their WordPress markup).
  return (post.html || "") + faqHtml(post.faq ?? []);
}

/** Questions/answers in the post (Rank Math FAQ blocks), for FAQPage schema. */
function faqEntities(html: string, url: string) {
  const out: {
    "@type": "Question";
    url: string;
    name: string;
    acceptedAnswer: { "@type": "Answer"; text: string };
  }[] = [];
  const text = (s: string) =>
    s
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  for (const m of html.matchAll(
    /<div id="([^"]+)" class="rank-math-list-item">\s*<h3 class="rank-math-question ?">([\s\S]*?)<\/h3>\s*<div class="rank-math-answer ?">([\s\S]*?)<\/div>\s*<\/div>/g,
  )) {
    out.push({
      "@type": "Question",
      url: `${url}#${m[1]}`,
      name: text(m[2]),
      acceptedAnswer: { "@type": "Answer", text: text(m[3]) },
    });
  }
  return out;
}

// ── Single post ─────────────────────────────────────────────────────────────

export function postImage(post: Post) {
  const m = asMedia(post.image);
  if (m?.filename) {
    const large = m.sizes?.large?.filename ? m.sizes.large : m;
    const srcset = [m.sizes?.card, m.sizes?.large, m]
      .filter((s): s is NonNullable<typeof s> => Boolean(s?.filename && s.width))
      .map((s) => `${mediaUrl(s.filename)} ${s.width}w`)
      .join(", ");
    return {
      src: mediaUrl(large.filename)!,
      alt: m.alt,
      width: large.width ?? undefined,
      height: large.height ?? undefined,
      srcset,
      sizes: "100vw",
      mime: m.mimeType ?? undefined,
      full: mediaUrl(m.filename)!,
      fullWidth: m.width ?? undefined,
      fullHeight: m.height ?? undefined,
    };
  }
  if (post.imageUrl) {
    const meta = (post.imageMeta ?? {}) as {
      width?: number;
      height?: number;
      srcset?: string;
      sizes?: string;
      og?: { url: string; width?: number; height?: number };
    };
    return {
      src: post.imageUrl,
      alt: post.imageAlt ?? "",
      width: meta.width,
      height: meta.height,
      srcset: meta.srcset,
      sizes: meta.sizes,
      mime: undefined,
      // WordPress shared the full-size file (the page shows a 1024px copy).
      full: meta.og?.url ?? post.imageUrl,
      fullWidth: meta.og?.width ?? meta.width,
      fullHeight: meta.og?.height ?? meta.height,
    };
  }
  return null;
}

export function postToPage(post: Post, ctaHeading: string): LegacyPage {
  const url = `${SITE}/blog/${post.slug}/`;
  const cats: Category[] = post.categories ?? [];
  const section = cats[0]?.name ?? "";
  const readTime = post.readTime || 1;
  const author = post.author || SITE_NAME;
  const img = postImage(post);
  const body = postBodyHtml(post);
  const modified = post.modifiedAt ?? post.updatedAt;

  const html = `
	<section style="border-bottom:1px solid var(--hair);">
		<div class="wrap-narrow" style="padding:120px 40px 56px;">
			<div class="reveal">
				<div class="mono" style="font-size:11.5px; font-weight:800; letter-spacing:1.6px; color:var(--accent); text-transform:uppercase;">
					${esc(section)} · ${readTime} min
				</div>
			</div>
			<h1 class="display-lg reveal balance" data-delay="1" style="margin-top:18px;">
				${esc(post.title)}
			</h1>
			<div class="text-muted mono reveal" data-delay="2" style="margin-top:22px; font-size:12px; letter-spacing:1.2px; text-transform:uppercase;">
				${shortDate(post.publishedAt)} · ${esc(author)}
			</div>
		</div>
	</section>
${
  img
    ? `
	<section class="section-sm" style="padding-bottom:0;">
		<div class="wrap-narrow">
			<div class="photo" style="aspect-ratio:16 / 9; border-radius:8px; overflow:hidden;">
				<img fetchpriority="high" loading="eager" width="${img.width ?? ""}" height="${img.height ?? ""}" src="${esc(img.src)}" class="attachment-large size-large wp-post-image" alt="${esc(img.alt)}" decoding="async"${img.srcset ? ` srcset="${esc(img.srcset)}" sizes="${esc(img.sizes ?? "100vw")}"` : ""}>
			</div>
		</div>
	</section>`
    : ""
}
	<style id="kyyba-single-post-css">${postTemplate.inlineCss}</style>
	<section class="section-sm">
		<div class="wrap-narrow">
			<div class="entry-content">
${body}
			</div>
		</div>
	</section>
	<section class="section surface">
		<div class="wrap" style="display:flex; justify-content:space-between; align-items:flex-end; gap:32px; flex-wrap:wrap;">
			<h2 class="display-md balance" style="max-width:700px;">
				${esc(ctaHeading)}
			</h2>
			<div style="display:flex; gap:12px; flex-wrap:wrap;">
				<a href="/booking/" class="btn btn-primary btn-lg">Book a session${ARROW}</a>
				<a href="/blog/" class="btn btn-ghost btn-lg">More posts${ARROW}</a>
			</div>
		</div>
	</section>
`;

  const title = post.seo?.title || `${post.title} | ${SITE_NAME}`;
  const description =
    post.seo?.description ||
    post.excerpt ||
    undefined;
  const share = asMedia(post.seo?.image);
  const ogImage = share?.filename
    ? {
        url: SITE + mediaUrl(share.filename),
        width: share.width,
        height: share.height,
        alt: share.alt,
        mime: share.mimeType,
      }
    : img
      ? {
          url: img.full.startsWith("http") ? img.full : SITE + img.full,
          width: img.fullWidth,
          height: img.fullHeight,
          alt: img.alt,
          mime: img.mime,
        }
      : null;
  const noindex = Boolean(post.seo?.noindex);

  const og: Record<string, string> = {
    "og:locale": "en_US",
    "og:type": "article",
    "og:title": title,
    ...(description ? { "og:description": description } : {}),
    "og:url": url,
    "og:site_name": SITE_NAME,
    "article:publisher": "https://www.facebook.com/kyybamusicstudios/",
    ...(post.tags?.length ? { "article:tag": post.tags.join(", ") } : {}),
    ...(section ? { "article:section": section } : {}),
    "og:updated_time": isoDate(modified),
    ...(ogImage
      ? {
          "og:image": ogImage.url,
          "og:image:width": String(ogImage.width ?? ""),
          "og:image:height": String(ogImage.height ?? ""),
          "og:image:alt": ogImage.alt ?? "",
        }
      : {}),
    "article:published_time": isoDate(post.publishedAt),
    "article:modified_time": isoDate(modified),
  };
  const twitter: Record<string, string> = {
    "twitter:card": "summary_large_image",
    "twitter:title": title,
    ...(description ? { "twitter:description": description } : {}),
    ...(ogImage ? { "twitter:image": ogImage.url } : {}),
    "twitter:label1": "Written by",
    "twitter:data1": author,
    "twitter:label2": "Time to read",
    "twitter:data2": `${readTime} minute${readTime === 1 ? "" : "s"}`,
  };

  const faq = faqEntities(body, url);
  const isWpAdmin = author === "admin";
  const graph: Record<string, unknown>[] = [
    ...schemaTemplate.shared,
    ...(ogImage
      ? [
          {
            "@type": "ImageObject",
            "@id": ogImage.url,
            url: ogImage.url,
            width: String(ogImage.width ?? ""),
            height: String(ogImage.height ?? ""),
            caption: ogImage.alt,
            inLanguage: "en-US",
          },
        ]
      : []),
    {
      "@type": faq.length ? ["WebPage", "FAQPage"] : "WebPage",
      "@id": `${url}#webpage`,
      url,
      name: title,
      datePublished: isoDate(post.publishedAt),
      dateModified: isoDate(modified),
      isPartOf: { "@id": `${SITE}/#website` },
      ...(ogImage ? { primaryImageOfPage: { "@id": ogImage.url } } : {}),
      inLanguage: "en-US",
      ...(faq.length ? { mainEntity: faq } : {}),
    },
    ...(isWpAdmin ? [schemaTemplate.person] : []),
    {
      "@type": "BlogPosting",
      headline: title,
      ...(post.seo?.keyword ? { keywords: post.seo.keyword } : {}),
      datePublished: isoDate(post.publishedAt),
      dateModified: isoDate(modified),
      ...(section ? { articleSection: section } : {}),
      author: isWpAdmin
        ? { "@id": schemaTemplate.person["@id"], name: "admin" }
        : {
            "@type": "Organization",
            name: author,
            "@id": `${SITE}/#organization`,
          },
      publisher: { "@id": `${SITE}/#organization` },
      ...(description ? { description } : {}),
      name: title,
      "@id": `${url}#richSnippet`,
      isPartOf: { "@id": `${url}#webpage` },
      ...(ogImage ? { image: { "@id": ogImage.url } } : {}),
      inLanguage: "en-US",
      mainEntityOfPage: { "@id": `${url}#webpage` },
    },
  ];

  const assets = (post.legacyAssets ?? null) as {
    styles: string[];
    bodyClass: string;
  } | null;
  return {
    url: `/blog/${post.slug}/`,
    route: `blog/${post.slug}`,
    seo: {
      title,
      description,
      robots: noindex ? ROBOTS_NOINDEX : ROBOTS_INDEX,
      canonical: noindex ? undefined : url,
      og,
      twitter,
    },
    jsonLd: [
      JSON.stringify({ "@context": "https://schema.org", "@graph": graph }),
    ],
    bodyClass: assets?.bodyClass ?? postTemplate.bodyClass,
    styles: assets?.styles ?? postTemplate.styles,
    html,
    scripts: postTemplate.scripts,
  };
}

// ── Lists (/blog/, /blog/page/N/, /blog/category/<slug>/…) ───────────────────

function card(p: PostCard): string {
  const img = p.image
    ? `
						<div class="photo zoomable" style="aspect-ratio:4 / 3;">
							<img src="${esc(p.image.src)}" alt="${esc(p.title)}" loading="lazy" decoding="async" class="" width="${p.image.width ?? ""}" height="${p.image.height ?? ""}">
						</div>`
    : "";
  return `
					<a href="/blog/${esc(p.slug)}/" class="card hover reveal" style="display:flex; flex-direction:column;">${img}
						<div class="card-pad" style="display:flex; flex-direction:column; gap:12px; flex:1;">
							<div class="mono" style="font-size:11px; font-weight:800; letter-spacing:1.6px; color:var(--accent); text-transform:uppercase;">${esc(p.category?.name ?? "")} · ${p.readTime} min</div>
							<h3 style="font-family:var(--font-display); font-size:26px; letter-spacing:0.1px; line-height:1.05;">${esc(p.title)}</h3>
							<p class="text-body" style="margin:0; font-size:14.5px; line-height:1.55;">${esc(p.excerpt)}</p>
							<div style="margin-top:auto; padding-top:16px; display:flex; justify-content:space-between; align-items:center; border-top:1px solid var(--hair);">
								<span class="text-muted" style="font-size:12px;">${shortDate(p.publishedAt)}</span>
								${ARROW_UP}
							</div>
						</div>
					</a>`;
}

/** WordPress paginate_links() with end_size 1, mid_size 1. */
function pagination(base: string, current: number, total: number): string {
  if (total < 2) return "";
  const href = (n: number) => (n === 1 ? base : `${base}page/${n}/`);
  const out: string[] = [];
  if (current > 1)
    out.push(`<a class="prev page-numbers" href="${href(current - 1)}">←</a>`);
  let dots = false;
  for (let n = 1; n <= total; n++) {
    if (n === current) {
      out.push(
        `<span aria-current="page" class="page-numbers current">${n}</span>`,
      );
      dots = true;
    } else if (
      n <= 1 ||
      (n >= current - 1 && n <= current + 1) ||
      n > total - 1
    ) {
      out.push(`<a class="page-numbers" href="${href(n)}">${n}</a>`);
      dots = true;
    } else if (dots) {
      out.push(`<span class="page-numbers dots">…</span>`);
      dots = false;
    }
  }
  if (current < total)
    out.push(`<a class="next page-numbers" href="${href(current + 1)}">→</a>`);
  return `
	<nav class="navigation pagination" aria-label="Posts pagination">
		<h2 class="screen-reader-text">Posts pagination</h2>
		<div class="nav-links">${out.join("\n")}</div>
	</nav>`;
}

export type ListingInput = {
  posts: PostCard[];
  page: number;
  perPage: number;
  category?: Category;
  blogTitle: string;
  blogDescription: string;
};

export const pageCount = (n: number, perPage: number) =>
  Math.max(1, Math.ceil(n / perPage));

export function listingToPage({
  posts,
  page,
  perPage,
  category,
  blogTitle,
  blogDescription,
}: ListingInput): LegacyPage | null {
  const total = pageCount(posts.length, perPage);
  if (page < 1 || page > total) return null;
  const base = category ? `/blog/category/${category.slug}/` : "/blog/";
  const path = page === 1 ? base : `${base}page/${page}/`;
  const url = SITE + path;
  const heading = category
    ? `Category: <span>${esc(category.name)}</span>`
    : `Notes from<br><span style="color:var(--accent)">the rooms.</span>`;
  const html = `
<section style="border-bottom:1px solid var(--hair);">
	<div class="wrap" style="padding:120px 40px 56px;">
		<div class="reveal"><div class="eyebrow">Journal</div></div>
		<h1 class="display-xl reveal balance" data-delay="1" style="margin-top:24px;">
			${heading}
		</h1>
	</div>
</section>

<section class="section-sm">
	<div class="wrap">
		<div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:24px;">
${posts
  .slice((page - 1) * perPage, page * perPage)
  .map(card)
  .join("")}
		</div>
		<div style="margin-top:48px; display:flex; justify-content:center; gap:12px;">
${pagination(base, page, total)}
		</div>
	</div>
</section>
`;
  const title = category
    ? category.seo?.title || `${category.name} - ${SITE_NAME}`
    : blogTitle;
  const description = category
    ? category.seo?.description || undefined
    : blogDescription;
  const noindex = Boolean(category?.seo?.noindex);
  const og: Record<string, string> = {
    "og:locale": "en_US",
    "og:type": category ? "article" : "website",
    "og:title": title,
    ...(description ? { "og:description": description } : {}),
    "og:url": url,
    "og:site_name": SITE_NAME,
    ...(category
      ? { "article:publisher": "https://www.facebook.com/kyybamusicstudios/" }
      : {}),
    "og:image": `${SITE}/wp-content/uploads/2026/06/cropped-Untitled-design-9.png`,
    "og:image:width": "500",
    "og:image:height": "500",
    "og:image:alt": "Atlanta Creative Studio",
  };
  const twitter: Record<string, string> = {
    "twitter:card": "summary_large_image",
    "twitter:title": title,
    ...(description ? { "twitter:description": description } : {}),
    "twitter:image": og["og:image"],
  };
  const graph = [
    ...schemaTemplate.shared,
    {
      "@type": "CollectionPage",
      "@id": `${url}#webpage`,
      url,
      name: title,
      isPartOf: { "@id": `${SITE}/#website` },
      inLanguage: "en-US",
    },
  ];
  return {
    url: path,
    route: path.slice(1, -1),
    seo: {
      title,
      description,
      robots: noindex ? ROBOTS_NOINDEX : ROBOTS_INDEX,
      canonical: noindex ? undefined : url,
      og,
      twitter,
    },
    jsonLd: [
      JSON.stringify({ "@context": "https://schema.org", "@graph": graph }),
    ],
    bodyClass: category
      ? `archive${page > 1 ? " paged" : ""} category category-${category.slug}${page > 1 ? ` paged-${page} category-paged-${page}` : ""} wp-theme-kyyba-studios elementor-default elementor-kit-206`
      : `blog${page > 1 ? ` paged paged-${page}` : ""} wp-theme-kyyba-studios elementor-default elementor-kit-206`,
    styles: listingTemplate.styles,
    html,
    scripts: listingTemplate.scripts,
  };
}
