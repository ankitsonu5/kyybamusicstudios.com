// Default rooms + add-ons, seeded into the database on first start.
// After seeding, the database is the source of truth (edit via /api/admin/rooms).
//
// ⚠️  RATES ARE PLACEHOLDERS. The live WordPress site shows "Pricing on request";
// the numbers below come from the old theme's booking wizard (Studio A $85/hr,
// 4 hr minimum, engineer +$35/hr). Confirm real pricing before going live.

export type RoomSeed = {
  id: string;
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
    name: "A Room w/Private Lounge",
    subtitle: "Studio A · Recording & production",
    description:
      "Recording, writing and production sessions with a private lounge.",
    image:
      "/wp-content/themes/kyyba-studios/assets/img/studio-a-control-room.jpg",
    hourlyRateCents: 8500,
    minHours: 4,
    maxHours: 12,
    openMinute: 10 * 60,
    closeMinute: 24 * 60,
    capacity: "Up to 8 people",
    sortOrder: 1,
  },
  {
    id: "b-room",
    name: "B Room",
    subtitle: "Writing, vocals & podcast",
    description:
      "A focused room for vocal sessions, writing and audio/video podcasts.",
    image:
      "/wp-content/themes/kyyba-studios/assets/img/studio-a-couch-plant.jpg",
    hourlyRateCents: 6000,
    minHours: 2,
    maxHours: 12,
    openMinute: 10 * 60,
    closeMinute: 24 * 60,
    capacity: "Up to 4 people",
    sortOrder: 2,
  },
  {
    id: "event-space",
    name: "Event Space",
    subtitle: "Event Loft · Listening parties & workshops",
    description:
      "Listening parties, workshops, panels and releases — up to 30 seated or 50 mixed.",
    image: "/wp-content/themes/kyyba-studios/assets/img/event-loft-empty.jpg",
    hourlyRateCents: 15000,
    minHours: 3,
    maxHours: 10,
    openMinute: 10 * 60,
    closeMinute: 24 * 60,
    capacity: "30 seated · 50 mixed",
    sortOrder: 3,
  },
];

export const ADDONS: AddonSeed[] = [
  {
    id: "engineer",
    name: "In-house engineer",
    description: "A Kyyba engineer runs the session for you.",
    pricing: "per_hour",
    priceCents: 3500,
    rooms: ["a-room", "b-room"],
    sortOrder: 1,
  },
];
