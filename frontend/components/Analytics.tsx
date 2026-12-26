import Script from "next/script";
import {
  GTM_IDS,
  META_PIXEL_ID,
  TRACKING_ENABLED,
  gtmNoscriptUrl,
  gtmSnippet,
  pixelSnippet,
} from "@/lib/tracking";

// Tracking carried over from WordPress (GTM container + Meta Pixel plugin).
export function Analytics() {
  if (!TRACKING_ENABLED) return null;
  return (
    <>
      {GTM_IDS.map((id) => (
        <Script key={id} id={`gtm-${id}`} strategy="afterInteractive">
          {gtmSnippet(id)}
        </Script>
      ))}
      {GTM_IDS.map((id) => (
        <noscript key={id}>
          <iframe
            src={gtmNoscriptUrl(id)}
            height="0"
            width="0"
            style={{ display: "none", visibility: "hidden" }}
          />
        </noscript>
      ))}
      {META_PIXEL_ID && (
        <Script id="meta-pixel" strategy="afterInteractive">
          {pixelSnippet(META_PIXEL_ID)}
        </Script>
      )}
    </>
  );
}
