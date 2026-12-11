// Shapes returned by the backend's public content API (/api/content/*,
// backend/src/cms/public.ts). Hand-written: only what the website uses.

export interface MediaSize {
  filename: string;
  width?: number | null;
  height?: number | null;
}

export interface Media {
  id: number;
  filename: string;
  alt: string;
  mimeType?: string | null;
  width?: number | null;
  height?: number | null;
  sizes?: { thumbnail?: MediaSize; card?: MediaSize; large?: MediaSize };
}

export interface Seo {
  title?: string | null;
  description?: string | null;
  image?: Media | null;
  noindex?: boolean | null;
}

export interface Category {
  id: number;
  name: string;
  slug: string;
  seo?: Seo;
}

export interface FaqItem {
  id?: string | null;
  question: string;
  answer: string;
}

/** A published post (GET /api/content/posts/:slug). */
export interface Post {
  id: number;
  title: string;
  slug: string;
  publishedAt: string;
  modifiedAt?: string | null;
  updatedAt: string;
  author?: string | null;
  tags?: string[] | null;
  /** Minutes; calculated from the text when the editor left it empty. */
  readTime: number;
  /** List summary; first words of the post when the editor left it empty. */
  excerpt: string;
  image?: Media | null;
  /** Featured image kept from WordPress (when no uploaded image is set). */
  imageUrl?: string | null;
  imageAlt?: string | null;
  imageMeta?: unknown;
  /** Extra WordPress stylesheets / body class for posts built with Elementor. */
  legacyAssets?: unknown;
  /** The post body (HTML). */
  html: string;
  faq?: FaqItem[] | null;
  categories: Category[];
  seo?: Seo & { keyword?: string | null };
}

/** A published post as the blog lists need it (GET /api/content/posts). */
export type PostSummary = Pick<
  Post,
  | "id"
  | "slug"
  | "title"
  | "publishedAt"
  | "modifiedAt"
  | "updatedAt"
  | "readTime"
  | "excerpt"
  | "image"
  | "imageUrl"
  | "imageAlt"
  | "imageMeta"
> & { categories: Pick<Category, "id" | "name" | "slug">[] };

export interface Page {
  id: number;
  title: string;
  route: string;
  html: string;
  /** JSON array of schema.org objects. */
  schema?: string | null;
  styles?: string[] | null;
  scripts?: string[] | null;
  bodyClass?: string | null;
  meta?: unknown;
  seo?: Seo;
  updatedAt: string;
}

export interface SiteLayout {
  header: string;
  footer: string;
}

export interface BlogSetting {
  metaTitle: string;
  metaDescription: string;
  postsPerPage: number;
  ctaHeading?: string | null;
}

export interface Redirect {
  from: string;
  to: string;
  type: number | string;
}
