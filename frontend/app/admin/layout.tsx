import type { Metadata, Viewport } from "next";
import "./admin.css";

/**
 * Root layout of the CMS admin (/admin/*). Separate from the website's root
 * layout: none of the site's CSS, header/footer HTML or tracking tags load here.
 */
export const metadata: Metadata = {
  title: { default: "Kyyba CMS", template: "%s · Kyyba CMS" },
  robots: { index: false, follow: false, nocache: true, googleBot: { index: false, follow: false } },
  icons: { icon: "/wp-content/uploads/2026/06/cropped-Untitled-design-9.png" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1, themeColor: "#080808" };

export default function AdminRootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en-US">
      <body className="min-h-dvh bg-surface">{children}</body>
    </html>
  );
}
