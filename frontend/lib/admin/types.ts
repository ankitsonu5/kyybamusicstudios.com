/** Shapes of the admin API (docs/ADMIN_API.md). */

export type Role = "admin" | "editor";
export type Permission = "content" | "bookings" | "settings" | "users" | "audit";
export type Me = {
  user: { id: string; email: string; name: string; role: Role };
  csrfToken: string;
  permissions: Permission[];
};

export type Paged<T> = { items: T[]; total: number; page: number; pageSize: number };
export const pageCount = (p: { total: number; pageSize: number }) => Math.max(1, Math.ceil(p.total / (p.pageSize || 1)));

export type MediaSize = { filename: string; width: number; height: number; url: string };
export type Media = {
  id: number;
  filename: string;
  alt: string;
  mime: string;
  filesize: number;
  width: number | null;
  height: number | null;
  url: string;
  thumbnailUrl: string | null;
  sizes: { thumbnail?: MediaSize; card?: MediaSize; large?: MediaSize };
  createdAt: string;
  usedIn?: { type: "post" | "page" | "category"; id: number; title: string }[];
};

export type PostStatus = "draft" | "published";
export type Faq = { id: string; question: string; answer: string };
export type PostRow = {
  id: number;
  title: string;
  slug: string;
  status: PostStatus;
  publishedAt: string | null;
  updatedAt: string;
  categories: { id: number; name: string }[];
  image: { src: string; alt: string } | null;
};
export type Post = {
  id: number;
  title: string;
  slug: string;
  status: PostStatus;
  publishedAt: string | null;
  modifiedAt: string | null;
  author: string;
  tags: string[];
  readTime: number | null;
  excerpt: string | null;
  image: Media | null;
  imageUrl: string | null;
  imageAlt: string | null;
  html: string;
  faq: Faq[];
  categoryIds: number[];
  seo: { title: string; description: string; keyword: string; image: Media | null; noindex: boolean };
  createdAt: string;
  updatedAt: string;
  url: string;
};

export type PageRow = { id: number; title: string; route: string; url: string; seo: { noindex: boolean }; updatedAt: string };
export type Page = {
  id: number;
  title: string;
  route: string;
  url: string;
  html: string;
  schema: string | null;
  seo: { title: string; description: string; image: Media | null; noindex: boolean };
  updatedAt: string;
};

export type Category = {
  id: number;
  name: string;
  slug: string;
  postCount: number;
  seo: { title: string; description: string; noindex: boolean };
};

export type Redirect = { id: number; from: string; to: string; type: 301 | 302; updatedAt: string };

export type Revision = { id: number; createdAt: string; user: { name: string } | null };

export type BookingSource = "studio" | "monday";
export type BookingRow = {
  source: BookingSource;
  id: string | number;
  reference: string;
  status: string;
  date: string;
  startTime: string;
  endTime: string;
  hours: number;
  room: string;
  name: string;
  email: string;
  phone: string;
  total: number;
  currency: string;
  paidAt: string | null;
  createdAt: string;
};
export type BookingDetail = BookingRow & {
  notes: string | null;
  addons: unknown;
  payment: { provider: string; sessionId: string; amountPaid: number } | null;
  emailSentAt: string | null;
};

export type AuditRow = {
  id: number;
  createdAt: string;
  user: { name: string; email: string } | null;
  action: string;
  entity: string;
  entityId: string;
  summary: string;
};

export type Dashboard = {
  counts: { posts: number; published: number; drafts: number; pages: number; media: number; redirects: number };
  recentPosts: { id: number; title: string; slug: string; status: PostStatus; updatedAt: string }[];
  upcomingBookings: BookingRow[];
  recentActivity: AuditRow[];
};

export type AdminUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  active: boolean;
  lastLoginAt: string | null;
  createdAt: string;
};

export type FormSubmission = { id: number | string; form: string; data: Record<string, unknown>; createdAt: string };

export type BookingEmailGroup = { subject: string; heading: string; intro: string; beforeYouCome: string; signOff: string };
export type BookingEmails = { studio: BookingEmailGroup; monday: BookingEmailGroup };
export type BlogSettings = { metaTitle: string; metaDescription: string; postsPerPage: number; ctaHeading: string };
export type SiteLayout = { header: string; footer: string; updatedAt: string | null };
