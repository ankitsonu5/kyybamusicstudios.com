import type { Metadata, Viewport } from "next";
import { getLayoutPart } from "@/lib/content";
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

export default async function RootLayout({ children }: LayoutProps<"/">) {
  const [header, footer] = await Promise.all([getLayoutPart("header"), getLayoutPart("footer")]);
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
        <LegacyRuntime />
        <Analytics />
      </body>
    </html>
  );
}
