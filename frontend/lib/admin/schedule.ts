/** Shapes + helpers of the scheduling admin API (docs/BOOKINGS.md). */
import type { BookingDetail, BookingRow } from "./types";

export type ResourceKind = "room" | "service";
export type Resource = {
  id: string;
  kind: ResourceKind;
  name: string;
  subtitle: string;
  description: string;
  image: string;
  hourlyRateCents: number;
  minHours: number;
  maxHours: number;
  openMinute: number;
  closeMinute: number;
  capacity: string;
  active: boolean;
  sortOrder: number;
  durationMinutes: number | null;
  priceCents: number | null;
  slotStepMinutes: 15 | 30 | 60;
  openDays: number[];
  color: string;
  seats: number;
  occupiesRoomId: string | null;
};

export type CalendarResource = {
  id: string;
  name: string;
  kind: ResourceKind | "monday";
  color: string;
  active: boolean;
  seats: number;
  occupiesRoomId: string | null;
  openMinute: number;
  closeMinute: number;
};
export type FullRow = BookingRow & {
  roomId: string;
  kind: ResourceKind | "monday";
  attendees: number;
  provider: string;
  origin: string;
  amountPaid: number;
};
export type CalendarEvent = FullRow & { resourceId: string };
export type Block = {
  id: string;
  roomId: string | null;
  date: string;
  startTime: string;
  endTime: string;
  kind: "closure" | "maintenance" | "hold" | "other";
  reason: string;
  user: { name: string } | null;
  createdAt: string;
};
export type CalendarData = {
  from: string;
  to: string;
  today: string;
  timezone: string;
  mondayRoomId: string | null;
  resources: CalendarResource[];
  events: CalendarEvent[];
  blocks: Block[];
};

export type Note = { id: number; body: string; user: { name: string } | null; userId: string | null; createdAt: string };
export type Refund = {
  id: string;
  amount: number;
  method: "stripe" | "mock" | "offline";
  status: "pending" | "succeeded" | "failed";
  reason: string;
  error: string | null;
  providerRefundId: string | null;
  user: { name: string } | null;
  createdAt: string;
};
export type FullBooking = BookingDetail & {
  roomId: string;
  kind: ResourceKind | "monday";
  attendees: number;
  origin: string;
  staffNotes: Note[];
  refunds: Refund[];
  refunded: number;
  refundable: number;
  balanceDue: number;
  reminderSentAt: string | null;
  outcomeAt: string | null;
};
export type Slot = { start: number; end: number; label: string; available: boolean; seatsLeft?: number };

export type Customer = {
  email: string;
  name: string;
  phone: string;
  tags: string[];
  bookingCount: number;
  totalPaid: number;
  lastVisit: string | null;
  nextVisit: string | null;
  leadCount: number;
  lastActivity: string | null;
  firstSeen: string | null;
};
export type LeadStatus = "new" | "contacted" | "booked" | "closed";
export type Lead = {
  id: number;
  form: string;
  formLabel: string;
  page: string;
  data: Record<string, unknown>;
  fields: { key: string; label: string; value: string }[];
  name: string;
  email: string;
  phone: string;
  status: LeadStatus;
  noteCount: number;
  notifiedAt: string | null;
  createdAt: string;
  updatedAt: string | null;
};
export type CustomerDetail = Customer & { bookings: FullRow[]; leads: Lead[]; notes: Note[] };
export type ReminderSettings = { enabled: boolean; hoursBefore: number; subject: string; intro: string };

export const LEAD_STATUSES: { value: LeadStatus; label: string }[] = [
  { value: "new", label: "New" },
  { value: "contacted", label: "Contacted" },
  { value: "booked", label: "Booked" },
  { value: "closed", label: "Closed" },
];
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** "HH:MM" → minutes after midnight */
export const toMin = (t: string) => {
  const [h, m] = t.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
/** minutes → "HH:MM" (24 h, 1440 → "24:00") */
export const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
/** minutes → "2:30 PM" */
export const ampm = (m: number) => {
  const h = Math.floor(m / 60) % 24;
  const mm = String(m % 60).padStart(2, "0");
  return `${h % 12 === 0 ? 12 : h % 12}:${mm} ${h < 12 ? "AM" : "PM"}`;
};
export const lengthLabel = (min: number) =>
  min % 60 === 0 ? `${min / 60} h` : min > 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`;
export const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
export const weekdayOf = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay();
/** Monday of the week containing d */
export const weekStart = (d: string) => addDays(d, -((weekdayOf(d) + 6) % 7));
export const monthStart = (d: string) => `${d.slice(0, 7)}-01`;
export const bookingHref = (b: { source: string; id: string | number }) => `/admin/bookings/${b.source}/${b.id}/`;
/** Dollars typed in a form → cents (NaN when invalid) */
export const toCents = (v: string) => {
  const t = v.trim().replace(/^\$/, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return NaN;
  return Math.round(Number(t) * 100);
};
