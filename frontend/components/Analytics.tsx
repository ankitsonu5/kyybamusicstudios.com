import Script from "next/script";
import {
  GTM_ID,
  META_PIXEL_ID,
  TRACKING_ENABLED,
  gtmSnippet,
  pixelSnippet,
} from "@/lib/tracking";

// Tracking carried over from WordPress (GTM container + Meta Pixel plugin).
export function Analytics() {
  if (!TRACKING_ENABLED) return null;
  return (
    <>
      {GTM_ID && (
        <Script id="gtm" strategy="afterInteractive">
          {gtmSnippet(GTM_ID)}
        </Script>
      )}
      {META_PIXEL_ID && (
        <Script id="meta-pixel" strategy="afterInteractive">
          {pixelSnippet(META_PIXEL_ID)}
        </Script>
      )}
    </>
  );
}
