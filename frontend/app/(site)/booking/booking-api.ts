// Client-side types + calls for the Node booking API (proxied via /api rewrite).

export type Room = {
  id: string;
  /** "room" = by the hour; "service" = fixed length + price per attendee */
  kind: "room" | "service";
  name: string;
  subtitle: string;
  description: string;
  image: string;
  hourlyRateCents: number;
  minHours: number;
  maxHours: number;
  openMinute: number;
  closeMinute: number;
  openDays: number[];
  capacity: string;
  durationMinutes: number | null;
  priceCents: number | null;
  seats: number;
  /** Free / price on request: confirmed without payment */
  free: boolean;
};

export type Addon = {
  id: string;
  name: string;
  description: string;
  pricing: "per_hour" | "flat";
  priceCents: number;
  rooms: string[];
};

export type BookingConfig = {
  rooms: Room[];
  services: Room[];
  /** Old/short link names → id (?room=podcast, ?room=consultation…) */
  aliases: Record<string, string>;
  addons: Addon[];
  currency: string;
  depositPercent: number;
  timezone: string;
  today: string;
  maxDaysAhead: number;
};

export type Slot = {
  start: number;
  end: number;
  label: string;
  available: boolean;
  seatsLeft?: number;
};

export type BookingStatus = {
  id: string;
  reference: string;
  status: "pending_payment" | "confirmed" | "cancelled" | "expired";
  room: { id: string; kind: "room" | "service"; name: string; image: string } | null;
  date: string;
  start: string;
  end: string;
  hours: number;
  durationMinutes: number;
  attendees: number;
  addons: string[];
  name: string;
  email: string;
  subtotalCents: number;
  amountPaidCents: number;
  balanceDueCents: number;
  currency: string;
};

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public fields?: Record<string, string[]>,
  ) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`/api/booking${path}`, {
    ...init,
    headers: { "content-type": "application/json", ...init?.headers },
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok)
    throw new ApiError(
      body.error ?? "Something went wrong.",
      res.status,
      body.fields,
    );
  return body as T;
}

export const api = {
  config: () => call<BookingConfig>("/config/"),
  availability: (room: string, date: string, hours: number, attendees = 1) =>
    call<{ slots: Slot[] }>(
      `/availability/?room=${encodeURIComponent(room)}&date=${date}&hours=${hours}&attendees=${attendees}`,
    ),
  create: (body: unknown) =>
    call<{ bookingId: string; reference: string; checkoutUrl: string; free?: boolean }>("/", {
      method: "POST",
      body: JSON.stringify(body),
    }),
  get: (id: string) => call<BookingStatus>(`/${encodeURIComponent(id)}/`),
};

export function money(cents: number, currency = "usd") {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: cents % 100 ? 2 : 0,
  }).format(cents / 100);
}

export function formatMinute(m: number) {
  const h = Math.floor(m / 60) % 24;
  const mm = String(m % 60).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
}

/** YYYY-MM-DD + n days (calendar arithmetic in UTC, no timezone drift) */
export function addDays(date: string, n: number) {
  const d = new Date(date + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export function prettyDate(
  date: string,
  opts: Intl.DateTimeFormatOptions = {
    weekday: "short",
    month: "short",
    day: "numeric",
  },
) {
  return new Date(date + "T12:00:00Z").toLocaleDateString("en-US", {
    ...opts,
    timeZone: "UTC",
  });
}
