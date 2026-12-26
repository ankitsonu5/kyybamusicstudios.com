// Default rooms + add-ons, seeded into the database on first start.
// After seeding, the database is the source of truth (edit via /api/admin/rooms).
//
// Rates are the studio's own online-scheduling prices (Thryv, Dec 2026):
// A Room 3 h $375, B Room 2 h $270 (both including an engineer), Event Space
// 1 h $200, Monday Madness $50/h; consulting/event services as listed on Thryv.
// Change them in the admin (Bookings → Rooms & services).

export type RoomSeed = {
  id: string;
  /** "room" = booked by the hour; "service" = fixed duration + fixed price (e.g. a consultation) */
  kind?: "room" | "service";
  name: string;
  subtitle: string;
  description: string;
  image: string;
  hourlyRateCents: number;
  minHours: number;
  maxHours: number;
  /** Opening/closing time as minutes after local midnight (close may be 1440 = midnight) */
  openMinute: number;
  closeMinute: number;
  capacity: string;
  sortOrder: number;
  /** Services only: fixed length and price of one appointment */
  durationMinutes?: number;
  priceCents?: number;
  /** Start times are offered every N minutes (default 60) */
  slotStepMinutes?: number;
  /** Weekdays it can be booked, 0 = Sunday (default every day) */
  openDays?: number[];
  /** Calendar colour in the admin */
  color: string;
  /** Attendees per time slot (rooms: 1) */
  seats?: number;
  /** Services only: a room this service also occupies while it runs (KYYLIVE → a-room) */
  occupiesRoomId?: string | null;
};

export type AddonSeed = {
  id: string;
  name: string;
  description: string;
  /** "per_hour" multiplies by session hours, "flat" is charged once */
  pricing: "per_hour" | "flat";
  priceCents: number;
  /** Room ids this add-on applies to; empty = all rooms */
  rooms: string[];
  sortOrder: number;
};

export const ROOMS: RoomSeed[] = [
  {
    id: "a-room",
    name: "A Room w/Private Lounge (Including Engineer)",
    subtitle: "Studio A · Recording & production",
    description:
      "Recording, writing and production sessions with a private lounge.",
    image:
      "/wp-content/themes/kyyba-studios/assets/img/studio-a-control-room.jpg",
    hourlyRateCents: 12500,
    minHours: 3,
    maxHours: 12,
    openMinute: 10 * 60,
    closeMinute: 24 * 60,
    capacity: "Up to 8 people",
    sortOrder: 1,
    color: "#c81e15",
  },
  {
    id: "b-room",
    name: "B Room (Including Engineer)",
    subtitle: "Writing, vocals & podcast",
    description:
      "A focused room for vocal sessions, writing and audio/video podcasts.",
    image:
      "/wp-content/themes/kyyba-studios/assets/img/studio-a-couch-plant.jpg",
    hourlyRateCents: 13500,
    minHours: 2,
    maxHours: 12,
    openMinute: 10 * 60,
    closeMinute: 24 * 60,
    capacity: "Up to 4 people",
    sortOrder: 2,
    color: "#2563eb",
  },
  {
    id: "event-space",
    name: "Event Space",
    subtitle: "Event Loft · Listening parties & workshops",
    description:
      "Listening parties, workshops, panels and releases — up to 30 seated or 50 mixed.",
    image: "/wp-content/themes/kyyba-studios/assets/img/event-loft-empty.jpg",
    hourlyRateCents: 20000,
    minHours: 1,
    maxHours: 10,
    openMinute: 10 * 60,
    closeMinute: 24 * 60,
    capacity: "30 seated · 50 mixed",
    sortOrder: 3,
    color: "#7c3aed",
  },
  // ── Services (consulting + events, previously Thryv). Each has its own calendar
  // and never blocks a studio room, except KYYLIVE, which is filmed in Studio A.
  // priceCents is per attendee; 0 = free / price on request (no online payment).
  // seats = attendees per time slot (1 = one-to-one).
  ...[
    {
      id: "artist-strategy",
      name: "Artist Strategy Consultation",
      subtitle: "Strategy session · 1:1",
      description:
        "Map your release schedule, brand positioning, and next 90-day action plan with a Kyyba strategist.",
      image: "/wp-content/themes/kyyba-studios/assets/img/studio-a-lounge-red.jpg",
      durationMinutes: 90,
      priceCents: 12500,
      seats: 1,
      color: "#0f766e",
    },
    {
      id: "ai-workshop",
      name: "AI & ChatGPT for Artists — 30-Minute Implementation (GROUP)",
      subtitle: "Group workshop",
      description:
        "Hands-on group workshop — use AI tools to write press releases, pitch emails, lyrics, and social content.",
      image: "/wp-content/themes/kyyba-studios/assets/img/event-panel.jpg",
      durationMinutes: 30,
      priceCents: 9900,
      seats: 10,
      color: "#0891b2",
    },
    {
      id: "collect-the-bag",
      name: "Collect The Bag™ — VIP Small Group",
      subtitle: "VIP royalty session · small group",
      description:
        "Deep-dive VIP session — we trace every uncollected royalty stream and build a recovery plan to get you paid.",
      image: "/wp-content/themes/kyyba-studios/assets/img/studio-a-lounge-door.jpg",
      durationMinutes: 30,
      priceCents: 8300,
      seats: 10,
      color: "#b45309",
    },
    {
      id: "distribution",
      name: "Artist Distribution Setup",
      subtitle: "Platform optimization",
      description:
        "Full setup on your distributor of choice — ISRC, UPC, metadata, cover art specs, and split management.",
      image: "/wp-content/themes/kyyba-studios/assets/img/studio-a-control-wide.jpg",
      durationMinutes: 60,
      priceCents: 0,
      seats: 1,
      color: "#4d7c0f",
    },
    {
      id: "label-advisory",
      name: "Label / Sublabel Advisory",
      subtitle: "Business guidance",
      description:
        "Structure your label or sublabel — distribution pipelines, royalty flows, and artist agreements.",
      image: "/wp-content/themes/kyyba-studios/assets/img/studio-a-window-pool.jpg",
      durationMinutes: 30,
      priceCents: 0,
      seats: 1,
      color: "#be185d",
    },
    {
      id: "live-performance",
      name: "KYYLIVE — In-Studio Filmed Performance",
      subtitle: "Exclusive filming · Studio A",
      description:
        "Book the studio for an exclusive live performance recording — professional multi-cam filming included.",
      image: "/wp-content/themes/kyyba-studios/assets/img/event-crowd.jpg",
      durationMinutes: 120,
      priceCents: 2500,
      seats: 10,
      occupiesRoomId: "a-room",
      color: "#ea580c",
    },
    {
      id: "royalty-audit",
      name: "Royalty Audit & Cleanup",
      subtitle: "Registration check",
      description:
        "We audit your PRO registrations, publishing splits, and streaming metadata — then fix what's missing.",
      image: "/wp-content/themes/kyyba-studios/assets/img/studio-a-control-room.jpg",
      durationMinutes: 60,
      priceCents: 30000,
      seats: 1,
      color: "#4338ca",
    },
  ].map(
    (x, i): RoomSeed => ({
      kind: "service",
      hourlyRateCents: 0,
      minHours: 1,
      maxHours: 1,
      slotStepMinutes: 30,
      openMinute: 10 * 60,
      closeMinute: 20 * 60,
      openDays: [1, 2, 3, 4, 5, 6],
      capacity: x.seats > 1 ? `Up to ${x.seats} attendees` : "1:1",
      sortOrder: 10 + i,
      ...x,
    }),
  ),
];

// The engineer is included in the room rates, so there is no paid add-on.
export const ADDONS: AddonSeed[] = [];
