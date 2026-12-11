import type { Metadata } from "next";
import { notFound } from "next/navigation";
import type { LegacyPage } from "@/lib/content";
import { listRoutes, resolveRoute } from "@/lib/routes";
import { LegacyStyles } from "@/components/legacy/LegacyStyles";
import { PageScripts } from "@/components/legacy/PageScripts";

// Every page, blog post and blog list comes from the CMS (/admin) and is
// prerendered at build time; edits in the CMS refresh it on the next request.
//
// The whole page depends on the URL, so there is no useful generic "shell" to
// stream first: let the route render as one piece (also for posts published
// after the build) instead of requiring a static shell.
export const instant = false;
export async function generateStaticParams() {
  const routes = await listRoutes();
  return routes.map(({ route }) => ({ slug: route ? route.split("/") : undefined }));
}

const routeOf = (slug?: string[]) => (slug ?? []).map(decodeURIComponent).join("/");

export async function generateMetadata({ params }: PageProps<"/[[...slug]]">): Promise<Metadata> {
  const page = await resolveRoute(routeOf((await params).slug));
  if (!page) return {};
  return toMetadata(page);
}

function toMetadata({ seo }: LegacyPage): Metadata {
  const og = seo.og;
  const tw = seo.twitter;
  const extra = Object.fromEntries(Object.entries(tw).filter(([k]) => /^twitter:(label|data)\d$/.test(k)));
  return {
    title: { absolute: seo.title },
    description: seo.description,
    robots: seo.robots,
    alternates: seo.canonical ? { canonical: seo.canonical } : undefined,
    openGraph: {
      title: og["og:title"],
      description: og["og:description"],
      url: og["og:url"],
      siteName: og["og:site_name"],
      locale: og["og:locale"],
      type: og["og:type"] === "article" ? "article" : "website",
      images: og["og:image"] ? [{ url: og["og:image"], alt: og["og:image:alt"], width: Number(og["og:image:width"]) || undefined, height: Number(og["og:image:height"]) || undefined }] : undefined,
      ...(og["og:type"] === "article"
        ? { publishedTime: og["article:published_time"], modifiedTime: og["article:modified_time"], section: og["article:section"], tags: og["article:tag"] ? og["article:tag"].split(", ") : undefined }
        : {}),
    },
    twitter: {
      card: (tw["twitter:card"] as "summary_large_image") ?? "summary_large_image",
      title: tw["twitter:title"],
      description: tw["twitter:description"],
      images: tw["twitter:image"] ? [tw["twitter:image"]] : undefined,
    },
    other: extra,
  };
}

export default async function LegacyRoute({ params }: PageProps<"/[[...slug]]">) {
  const page = await resolveRoute(routeOf((await params).slug));
  if (!page) notFound();
  return (
    <>
      <LegacyStyles styles={page.styles} />
      {page.jsonLd.map((ld, i) => (
        <script key={i} type="application/ld+json" dangerouslySetInnerHTML={{ __html: ld }} />
      ))}
      <main dangerouslySetInnerHTML={{ __html: page.html }} />
      <PageScripts scripts={page.scripts} bodyClass={page.bodyClass} />
    </>
  );
}
