import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { getLayoutParts } from "@/lib/cms";
import { LegacyRuntime } from "@/components/legacy/LegacyRuntime";
import { Analytics } from "@/components/Analytics";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? "https://kyybamusicstudios.com"),
  title: { default: "Kyyba Music Studios", template: "%s" },
  icons: { icon: "/wp-content/uploads/2026/06/cropped-Untitled-design-9.png" },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

// Same pre-paint theme bootstrap the WordPress theme printed in <head>.
const THEME_BOOT = `(function(){var t='dark';try{t=localStorage.getItem('km-theme')||'dark'}catch(e){}document.documentElement.setAttribute('data-theme',t);document.documentElement.className=document.documentElement.className.replace('no-js','js')})()`;

// Runs as soon as the page HTML is parsed, before React loads, so above-the-fold
// ".reveal" content (hero headings) fades in immediately instead of waiting for
// hydration. Same observer settings as initReveal() in components/legacy/theme.js,
// which takes over on client-side navigations.
const EARLY_REVEAL = `(function(){if(!('IntersectionObserver' in window))return;var io=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{rootMargin:'-10% 0px -8% 0px',threshold:0.05});document.querySelectorAll('.reveal:not(.in)').forEach(function(el){io.observe(el)})})()`;

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const { header, footer } = await getLayoutParts();
  return (
    <html lang="en-US" data-theme="dark" className="no-js" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT }} />
      </head>
      <body className="wp-theme-kyyba-studios elementor-default elementor-kit-206" suppressHydrationWarning>
        {/* display:contents keeps the sticky header's containing block = <body>, like on WordPress */}
        <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: header }} />
        {children}
        <div style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: footer }} />
        <script dangerouslySetInnerHTML={{ __html: EARLY_REVEAL }} />
        {/* usePathname() inside: must sit in Suspense so pages can be re-rendered after a CMS edit */}
        <Suspense fallback={null}>
          <LegacyRuntime />
        </Suspense>
        <Analytics />
      </body>
    </html>
  );
}
