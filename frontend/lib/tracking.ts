// Ads / analytics tracking shared by the Next.js pages and the Monday Madness page.
// GTM container + Meta Pixel carried over from WordPress; override with env vars.

/** Same GTM containers as the WordPress site (comma-separated in NEXT_PUBLIC_GTM_ID). */
export const GTM_IDS = (
  process.env.NEXT_PUBLIC_GTM_ID ?? "GTM-N384RKMJ,GTM-NJWN9M2K"
)
  .split(",")
  .map((id) => id.trim())
  .filter((id) => /^GTM-[A-Z0-9]+$/.test(id));
export const GTM_ID = GTM_IDS[0] ?? "";
export const META_PIXEL_ID =
  process.env.NEXT_PUBLIC_META_PIXEL_ID ?? "4444348665809206";
/** Only production sends hits, so local testing never pollutes ad data. */
export const TRACKING_ENABLED = process.env.NODE_ENV === "production";

export const gtmNoscriptUrl = (id: string) =>
  `https://www.googletagmanager.com/ns.html?id=${id}`;

export const gtmSnippet = (id = GTM_ID) =>
  `(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${id}');`;

export const pixelSnippet = (id = META_PIXEL_ID) =>
  `!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${id}');fbq('track','PageView');`;

// ---------------------------------------------------------------- conversions
// GA4 ecommerce events in the dataLayer (begin_checkout / purchase) for GTM, and
// the matching Meta Pixel standard events (InitiateCheckout / Purchase).

export type TrackedBooking = {
  id: string; // booking id = transaction id (also Meta eventID for dedup)
  name: string; // what was booked, e.g. "B Room" or "Monday Madness"
  category: string; // "studio" | "monday-madness"
  valueCents: number; // amount charged now
  currency: string;
};

type Win = Window & {
  dataLayer?: unknown[];
  fbq?: (...args: unknown[]) => void;
};

function send(event: "begin_checkout" | "purchase", b: TrackedBooking) {
  const w = window as Win;
  const value = Math.round(b.valueCents) / 100;
  const currency = b.currency.toUpperCase();
  const items = [
    {
      item_id: b.category,
      item_name: b.name,
      item_category: b.category,
      price: value,
      quantity: 1,
    },
  ];
  w.dataLayer = w.dataLayer || [];
  w.dataLayer.push({ ecommerce: null });
  w.dataLayer.push({
    event,
    ecommerce: {
      ...(event === "purchase" ? { transaction_id: b.id } : {}),
      value,
      currency,
      items,
    },
  });
  w.fbq?.(
    "track",
    event === "purchase" ? "Purchase" : "InitiateCheckout",
    {
      value,
      currency,
      content_name: b.name,
      content_category: b.category,
    },
    { eventID: `${event}-${b.id}` },
  );
}

export function trackBeginCheckout(b: TrackedBooking) {
  send("begin_checkout", b);
}

/** Fires once per booking, even if the confirmation page is reloaded. */
export function trackPurchase(b: TrackedBooking) {
  const key = `kyyba-purchase-tracked-${b.id}`;
  try {
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, "1");
  } catch {}
  send("purchase", b);
}
