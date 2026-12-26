"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Lock,
  Plus,
  Trash2,
} from "lucide-react";
import { RequirePermission } from "@/components/admin/AdminShell";
import {
  Button,
  ErrorNote,
  Modal,
  PageTitle,
  Select,
  Spinner,
  TextInput,
  useConfirm,
  useToast,
} from "@/components/admin/ui";
import { ApiError, del, errorText, post, qs } from "@/lib/admin/client";
import { formatDay } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import { useParamState, useSyncQuery } from "@/lib/admin/url-state";
import {
  WEEKDAYS,
  addDays,
  ampm,
  bookingHref,
  hhmm,
  monthStart,
  toMin,
  weekStart,
  weekdayOf,
  type Block,
  type CalendarData,
  type CalendarEvent,
  type CalendarResource,
} from "@/lib/admin/schedule";

type View = "day" | "week" | "month";
const DAY_START = 8 * 60;
const DAY_END = 24 * 60;
const SLOT = 30;
const PX_PER_MIN = 1; // 30 px per half hour
const todayLocal = () =>
  new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });

export default function CalendarPage() {
  return (
    <RequirePermission perm="bookings">
      <CalendarScreen />
    </RequirePermission>
  );
}

function range(view: View, date: string): [string, string] {
  if (view === "day") return [date, date];
  if (view === "week") {
    const s = weekStart(date);
    return [s, addDays(s, 6)];
  }
  const first = monthStart(date);
  const gridStart = weekStart(first);
  return [gridStart, addDays(gridStart, 41)];
}

type Selection = {
  date: string;
  resourceId: string | null;
  start: number;
  end: number;
};

function CalendarScreen() {
  const [view, setView] = useParamState("view", "week");
  const [date, setDate] = useParamState("date", todayLocal());
  const [hidden, setHidden] = useState<string[]>([]);
  const v = (["day", "week", "month"].includes(view) ? view : "week") as View;
  useSyncQuery({ view: v, date });
  const [from, to] = range(v, date);
  const { data, error, loading, reload } = useResource<CalendarData>(
    `/calendar${qs({ from, to })}`,
  );
  const [selection, setSelection] = useState<Selection | null>(null);
  const [openBlock, setOpenBlock] = useState<Block | null>(null);

  const step = (dir: number) => {
    if (v === "day") setDate(addDays(date, dir));
    else if (v === "week") setDate(addDays(date, 7 * dir));
    else {
      const [y, m] = date.split("-").map(Number);
      const d = new Date(Date.UTC(y!, m! - 1 + dir, 1));
      setDate(d.toISOString().slice(0, 10));
    }
  };
  const title =
    v === "day"
      ? formatDay(date)
      : v === "week"
        ? `${formatDay(from)} – ${formatDay(to)}`
        : new Date(`${monthStart(date)}T12:00:00Z`).toLocaleDateString(
            "en-US",
            { month: "long", year: "numeric", timeZone: "UTC" },
          );

  const resources = (data?.resources ?? []).filter(
    (r) => r.active || data?.events.some((e) => e.resourceId === r.id),
  );
  const visible = resources.filter((r) => !hidden.includes(r.id));
  const byId = useMemo(
    () => new Map((data?.resources ?? []).map((r) => [r.id, r])),
    [data],
  );
  const events = (data?.events ?? []).filter(
    (e) => !hidden.includes(e.resourceId),
  );
  const blocks = (data?.blocks ?? []).filter(
    (b) => b.roomId === null || !hidden.includes(b.roomId),
  );

  return (
    <>
      <PageTitle
        title="Calendar"
        description={
          <>
            Every booking — studio rooms, services and Monday Madness — plus
            blocked time, in studio time (Atlanta). Drag across empty time to
            block it or add a booking.
          </>
        }
        actions={
          <>
            <Button
              onClick={() =>
                setSelection({
                  date,
                  resourceId: null,
                  start: 10 * 60,
                  end: 12 * 60,
                })
              }
            >
              <Lock className="size-4" aria-hidden /> Block time
            </Button>
            <Link
              href={`/admin/bookings/new/${qs({ date })}`}
              className="btn-primary"
            >
              <Plus className="size-4" aria-hidden /> New booking
            </Link>
          </>
        }
      />
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="inline-flex rounded-lg border border-line bg-white">
          <button
            type="button"
            className="inline-flex size-10 items-center justify-center hover:bg-surface"
            onClick={() => step(-1)}
            aria-label="Previous"
          >
            <ChevronLeft className="size-4" />
          </button>
          <button
            type="button"
            className="min-h-10 border-x border-line px-3 text-sm font-semibold hover:bg-surface"
            onClick={() => setDate(todayLocal())}
          >
            Today
          </button>
          <button
            type="button"
            className="inline-flex size-10 items-center justify-center hover:bg-surface"
            onClick={() => step(1)}
            aria-label="Next"
          >
            <ChevronRight className="size-4" />
          </button>
        </div>
        <h2 className="min-w-48 text-lg font-semibold" aria-live="polite">
          {title}
        </h2>
        <div
          role="tablist"
          aria-label="Calendar view"
          className="ml-auto inline-flex gap-1 rounded-lg bg-surface-2 p-1"
        >
          {(["day", "week", "month"] as View[]).map((k) => (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={v === k}
              onClick={() => setView(k)}
              className={`min-h-9 rounded-md px-4 text-sm font-semibold capitalize ${v === k ? "bg-white text-ink shadow-sm" : "text-ink-muted hover:text-ink"}`}
            >
              {k}
            </button>
          ))}
        </div>
        <input
          type="date"
          className="field-input w-auto"
          value={date}
          onChange={(e) => e.target.value && setDate(e.target.value)}
          aria-label="Go to date"
        />
      </div>
      {data && (
        <div
          className="mb-3 flex flex-wrap gap-1.5"
          aria-label="Show rooms and services"
        >
          {resources.map((r) => {
            const on = !hidden.includes(r.id);
            return (
              <button
                key={r.id}
                type="button"
                aria-pressed={on}
                onClick={() =>
                  setHidden(
                    on ? [...hidden, r.id] : hidden.filter((x) => x !== r.id),
                  )
                }
                className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold ${on ? "border-line bg-white" : "border-dashed border-line bg-surface text-ink-muted line-through"}`}
              >
                <span
                  className="inline-block size-2.5 rounded-full"
                  style={{ background: r.color }}
                  aria-hidden
                />
                {shortName(r.name)}
              </button>
            );
          })}
        </div>
      )}
      {error && <ErrorNote error={error} onRetry={reload} />}
      {loading && !data && <Spinner />}
      {data && v === "day" && (
        <TimeGrid
          columns={visible.map((r) => ({
            key: r.id,
            label: shortName(r.name),
            color: r.color,
            date,
            resourceId: r.id,
          }))}
          events={events}
          blocks={blocks}
          byId={byId}
          today={data.today}
          onSelect={setSelection}
          onBlock={setOpenBlock}
          matches={(col, e) =>
            e.resourceId === col.resourceId && e.date === col.date
          }
          blockMatches={(col, b) =>
            b.date === col.date &&
            (b.roomId === null || b.roomId === col.resourceId)
          }
        />
      )}
      {data && v === "week" && (
        <TimeGrid
          columns={Array.from({ length: 7 }, (_, i) => {
            const d = addDays(from, i);
            return {
              key: d,
              label: `${WEEKDAYS[weekdayOf(d)]} ${Number(d.slice(8))}`,
              date: d,
              resourceId: null,
              onLabel: () => (setDate(d), setView("day")),
            };
          })}
          events={events}
          blocks={blocks}
          byId={byId}
          today={data.today}
          onSelect={setSelection}
          onBlock={setOpenBlock}
          matches={(col, e) => e.date === col.date}
          blockMatches={(col, b) => b.date === col.date}
        />
      )}
      {data && v === "month" && (
        <MonthGrid
          from={from}
          month={date.slice(0, 7)}
          today={data.today}
          events={events}
          blocks={blocks}
          byId={byId}
          onDay={(d) => {
            setDate(d);
            setView("day");
          }}
        />
      )}
      <SelectionModal
        selection={selection}
        resources={resources.filter((r) => r.kind !== "monday")}
        onClose={() => setSelection(null)}
        onDone={() => {
          setSelection(null);
          reload();
        }}
      />
      <BlockModal
        block={openBlock}
        byId={byId}
        onClose={() => setOpenBlock(null)}
        onDeleted={() => (setOpenBlock(null), reload())}
      />
    </>
  );
}

const shortName = (n: string) =>
  n
    .replace(/\s*\((Including Engineer|GROUP)\)/i, "")
    .replace(/ w\/Private Lounge/, "")
    .replace(/ — .*/, "");

type Column = {
  key: string;
  label: string;
  color?: string;
  date: string;
  resourceId: string | null;
  onLabel?: () => void;
};

/** Lane layout: overlapping items side by side. */
function lanes<T extends { s: number; e: number }>(items: T[]) {
  const sorted = [...items].sort((a, b) => a.s - b.s || b.e - a.e);
  const laneEnds: number[] = [];
  const out = sorted.map((it) => {
    let lane = laneEnds.findIndex((end) => end <= it.s);
    if (lane === -1) lane = laneEnds.push(0) - 1;
    laneEnds[lane] = it.e;
    return { ...it, lane };
  });
  return out.map((o) => ({ ...o, laneCount: Math.max(1, laneEnds.length) }));
}

function TimeGrid({
  columns,
  events,
  blocks,
  byId,
  today,
  onSelect,
  onBlock,
  matches,
  blockMatches,
}: {
  columns: Column[];
  events: CalendarEvent[];
  blocks: Block[];
  byId: Map<string, CalendarResource>;
  today: string;
  onSelect: (s: Selection) => void;
  onBlock: (b: Block) => void;
  matches: (c: Column, e: CalendarEvent) => boolean;
  blockMatches: (c: Column, b: Block) => boolean;
}) {
  const router = useRouter();
  type Drag = { col: string; a: number; b: number } | null;
  const [drag, setDragState] = useState<Drag>(null);
  const dragRef = useRef<Drag>(null);
  const setDrag = (d: Drag) => {
    dragRef.current = d;
    setDragState(d);
  };
  const height = (DAY_END - DAY_START) * PX_PER_MIN;
  const minuteAt = (el: HTMLElement, clientY: number) => {
    const y = clientY - el.getBoundingClientRect().top;
    return Math.max(
      DAY_START,
      Math.min(
        DAY_END - SLOT,
        DAY_START + Math.floor(y / PX_PER_MIN / SLOT) * SLOT,
      ),
    );
  };
  const hours = Array.from(
    { length: (DAY_END - DAY_START) / 60 },
    (_, i) => DAY_START + i * 60,
  );
  if (!columns.length)
    return (
      <p className="rounded-xl border border-line bg-white p-6 text-ink-muted">
        Choose at least one room or service above.
      </p>
    );
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-white">
      <div
        className="grid"
        style={{
          gridTemplateColumns: `4rem repeat(${columns.length}, minmax(9rem, 1fr))`,
          minWidth: `${4 + columns.length * 9}rem`,
        }}
      >
        <div className="sticky top-0 z-10 border-b border-line bg-white" />
        {columns.map((c) => (
          <div
            key={c.key}
            className={`sticky top-0 z-10 border-b border-l border-line px-2 py-2 text-center text-sm font-semibold ${c.date === today && !c.resourceId ? "bg-brand-50" : "bg-white"}`}
          >
            {c.onLabel ? (
              <button
                type="button"
                className="underline-offset-2 hover:underline"
                onClick={c.onLabel}
              >
                {c.label}
              </button>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                {c.color && (
                  <span
                    className="inline-block size-2.5 rounded-full"
                    style={{ background: c.color }}
                    aria-hidden
                  />
                )}
                {c.label}
              </span>
            )}
          </div>
        ))}
        <div className="relative" style={{ height }}>
          {hours.map((h) => (
            <div
              key={h}
              className="absolute right-2 -translate-y-2 text-xs text-ink-muted"
              style={{ top: (h - DAY_START) * PX_PER_MIN }}
            >
              {h > DAY_START && ampm(h).replace(":00", "")}
            </div>
          ))}
        </div>
        {columns.map((c) => {
          const evs = events.filter((e) => matches(c, e));
          const bls = blocks.filter((b) => blockMatches(c, b));
          const laid = lanes([
            ...evs.map((e) => ({
              s: toMin(e.startTime),
              e: toMin(e.endTime),
              ev: e as CalendarEvent | null,
              bl: null as Block | null,
            })),
            ...bls.map((b) => ({
              s: toMin(b.startTime),
              e: toMin(b.endTime),
              ev: null as CalendarEvent | null,
              bl: b,
            })),
          ]);
          const sel =
            drag && drag.col === c.key
              ? [Math.min(drag.a, drag.b), Math.max(drag.a, drag.b) + SLOT]
              : null;
          return (
            <div
              key={c.key}
              className="relative cursor-crosshair touch-none border-l border-line select-none"
              style={{
                height,
                backgroundImage: `repeating-linear-gradient(to bottom, transparent 0, transparent ${60 * PX_PER_MIN - 1}px, var(--color-line) ${60 * PX_PER_MIN - 1}px, var(--color-line) ${60 * PX_PER_MIN}px)`,
              }}
              data-testid={`col-${c.key}`}
              onPointerDown={(e) => {
                if ((e.target as HTMLElement).closest("[data-item]")) return;
                (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
                const m = minuteAt(e.currentTarget, e.clientY);
                setDrag({ col: c.key, a: m, b: m });
              }}
              onPointerMove={(e) => {
                const d = dragRef.current;
                if (d && d.col === c.key)
                  setDrag({ ...d, b: minuteAt(e.currentTarget, e.clientY) });
              }}
              onPointerUp={() => {
                const d = dragRef.current;
                setDrag(null);
                if (!d || d.col !== c.key) return;
                onSelect({
                  date: c.date,
                  resourceId: c.resourceId,
                  start: Math.min(d.a, d.b),
                  end: Math.max(d.a, d.b) + SLOT,
                });
              }}
            >
              {laid.map((it) => {
                const top =
                  (Math.max(it.s, DAY_START) - DAY_START) * PX_PER_MIN;
                const h = Math.max(
                  18,
                  (Math.min(it.e, DAY_END) - Math.max(it.s, DAY_START)) *
                    PX_PER_MIN -
                    2,
                );
                const style = {
                  top,
                  height: h,
                  left: `calc(${(it.lane / it.laneCount) * 100}% + 2px)`,
                  width: `calc(${100 / it.laneCount}% - 4px)`,
                };
                if (it.bl) {
                  const b = it.bl;
                  return (
                    <button
                      key={`b${b.id}`}
                      type="button"
                      data-item
                      onClick={() => onBlock(b)}
                      className="absolute overflow-hidden rounded-md border border-[#a1a1aa] p-1 text-left text-xs text-ink"
                      style={{
                        ...style,
                        background:
                          "repeating-linear-gradient(135deg,#f4f4f5 0 6px,#e4e4e7 6px 12px)",
                      }}
                      title={`${b.kind}: ${b.reason}`}
                    >
                      <span className="font-semibold capitalize">
                        {b.kind === "hold" ? "Private hold" : b.kind}
                      </span>
                      {b.roomId === null && !c.resourceId
                        ? " · all rooms"
                        : c.resourceId
                          ? ""
                          : ` · ${shortName(byId.get(b.roomId ?? "")?.name ?? "")}`}
                      {b.reason && (
                        <span className="block truncate text-ink-muted">
                          {b.reason}
                        </span>
                      )}
                    </button>
                  );
                }
                const e = it.ev!;
                const r = byId.get(e.resourceId);
                const dim =
                  e.status === "pending_payment" || e.status === "cancelled";
                return (
                  <button
                    key={`e${e.source}${e.id}`}
                    type="button"
                    data-item
                    onClick={() => router.push(bookingHref(e))}
                    className={`absolute overflow-hidden rounded-md border-l-4 p-1 text-left text-xs text-ink shadow-sm hover:brightness-95 ${dim ? "opacity-70" : ""}`}
                    style={{
                      ...style,
                      borderLeftColor: r?.color ?? "#52525b",
                      background: `color-mix(in srgb, ${r?.color ?? "#52525b"} 14%, white)`,
                    }}
                    title={`${e.startTime}–${e.endTime} ${e.name} · ${e.room} · ${e.status}`}
                  >
                    <span className="font-semibold">
                      {ampm(toMin(e.startTime))} {e.name}
                    </span>
                    {!c.resourceId && (
                      <span className="block truncate">
                        {shortName(e.room)}
                      </span>
                    )}
                    <span className="block truncate text-ink-muted">
                      {e.attendees > 1 ? `${e.attendees} attendees · ` : ""}
                      {e.status === "confirmed"
                        ? e.reference
                        : e.status.replace(/_/g, " ")}
                    </span>
                  </button>
                );
              })}
              {sel && (
                <div
                  className="pointer-events-none absolute inset-x-1 rounded-md border-2 border-brand-600 bg-brand-50/70 text-center text-xs font-semibold text-brand-700"
                  style={{
                    top: (sel[0]! - DAY_START) * PX_PER_MIN,
                    height: (sel[1]! - sel[0]!) * PX_PER_MIN,
                  }}
                >
                  {ampm(sel[0]!)} – {ampm(sel[1]!)}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function MonthGrid({
  from,
  month,
  today,
  events,
  blocks,
  byId,
  onDay,
}: {
  from: string;
  month: string;
  today: string;
  events: CalendarEvent[];
  blocks: Block[];
  byId: Map<string, CalendarResource>;
  onDay: (d: string) => void;
}) {
  const router = useRouter();
  const days = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  return (
    <div className="overflow-x-auto rounded-xl border border-line bg-white">
      <div className="grid min-w-[48rem] grid-cols-7">
        {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((d) => (
          <div
            key={d}
            className="border-b border-line px-2 py-2 text-center text-xs font-semibold text-ink-muted uppercase"
          >
            {d}
          </div>
        ))}
        {days.map((d) => {
          const evs = events.filter((e) => e.date === d);
          const bls = blocks.filter((b) => b.date === d);
          const items = [
            ...bls.map((b) => ({
              key: `b${b.id}`,
              s: toMin(b.startTime),
              node: (
                <span className="truncate text-ink-muted">
                  ⛔ {b.kind === "hold" ? "Hold" : b.kind}{" "}
                  {b.roomId
                    ? shortName(byId.get(b.roomId)?.name ?? "")
                    : "· all"}
                </span>
              ),
            })),
            ...evs.map((e) => ({
              key: `e${e.source}${e.id}`,
              s: toMin(e.startTime),
              node: (
                <button
                  type="button"
                  onClick={() => router.push(bookingHref(e))}
                  className="flex w-full min-w-0 items-center gap-1 text-left hover:underline"
                >
                  <span
                    className="inline-block size-2 shrink-0 rounded-full"
                    style={{ background: byId.get(e.resourceId)?.color }}
                    aria-hidden
                  />
                  <span className="truncate">
                    {e.startTime} {e.name}
                  </span>
                </button>
              ),
            })),
          ].sort((a, b) => a.s - b.s);
          return (
            <div
              key={d}
              className={`min-h-28 border-b border-l border-line p-1.5 text-xs ${d.slice(0, 7) !== month ? "bg-surface text-ink-muted" : ""}`}
            >
              <button
                type="button"
                onClick={() => onDay(d)}
                className={`mb-1 inline-flex size-7 items-center justify-center rounded-full font-semibold hover:bg-surface-2 ${d === today ? "bg-brand-600 text-white hover:bg-brand-700" : ""}`}
                aria-label={`Open ${formatDay(d)}`}
              >
                {Number(d.slice(8))}
              </button>
              <ul className="space-y-0.5">
                {items.slice(0, 4).map((it) => (
                  <li key={it.key} className="flex min-w-0">
                    {it.node}
                  </li>
                ))}
              </ul>
              {items.length > 4 && (
                <button
                  type="button"
                  className="mt-0.5 font-semibold text-brand-700 hover:underline"
                  onClick={() => onDay(d)}
                >
                  +{items.length - 4} more
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SelectionModal({
  selection,
  resources,
  onClose,
  onDone,
}: {
  selection: Selection | null;
  resources: CalendarResource[];
  onClose: () => void;
  onDone: () => void;
}) {
  return (
    <Modal title="Selected time" open={!!selection} onClose={onClose}>
      {selection && (
        <SelectionForm
          key={JSON.stringify(selection)}
          selection={selection}
          resources={resources}
          onDone={onDone}
        />
      )}
    </Modal>
  );
}

function SelectionForm({
  selection,
  resources,
  onDone,
}: {
  selection: Selection;
  resources: CalendarResource[];
  onDone: () => void;
}) {
  const toast = useToast();
  const [roomId, setRoomId] = useState(selection.resourceId ?? "");
  const [date, setDate] = useState(selection.date);
  const [dateTo, setDateTo] = useState("");
  const [start, setStart] = useState(hhmm(selection.start));
  const [end, setEnd] = useState(hhmm(selection.end));
  const [kind, setKind] = useState<Block["kind"]>("hold");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [conflicts, setConflicts] = useState<
    { reference: string; name: string; room: string; date: string }[] | null
  >(null);
  const [fields, setFields] = useState<Record<string, string>>({});
  const room = resources.find((r) => r.id === roomId);
  const newHref = `/admin/bookings/new/${qs({ room: roomId || undefined, date, start, duration: toMin(end) - toMin(start) })}`;

  async function block(force = false) {
    setBusy(true);
    setFields({});
    try {
      await post("/blocks", {
        roomId: roomId || null,
        date,
        dateTo: dateTo || undefined,
        startTime: start,
        endTime: end,
        kind,
        reason,
        force,
      });
      toast(
        "success",
        "Time blocked. It can't be booked online or in the admin.",
      );
      onDone();
    } catch (e) {
      if (
        e instanceof ApiError &&
        e.status === 409 &&
        Array.isArray(e.body?.conflicts)
      )
        setConflicts(e.body.conflicts as never);
      else {
        if (e instanceof ApiError) setFields(e.fields);
        toast("error", errorText(e, "Could not block the time."));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="rounded-lg bg-surface p-3 text-sm">
        <Link href={newHref} className="btn-primary">
          <Plus className="size-4" aria-hidden /> New booking at this time
        </Link>
        <p className="mt-2 text-ink-muted">
          …or block the time below (closure, maintenance, private hold). Blocked
          time can&apos;t be booked by anyone, including Monday Madness.
        </p>
      </div>
      <Select
        label="Room or service"
        value={roomId}
        onChange={setRoomId}
        placeholder="Everything (studio closed)"
        options={resources.map((r) => ({ value: r.id, label: r.name }))}
        hint={
          room?.id === "a-room"
            ? "Also blocks Monday Madness and KYYLIVE (filmed in Studio A)."
            : undefined
        }
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <TextInput
          label="Date"
          type="date"
          value={date}
          onChange={setDate}
          required
        />
        <TextInput
          label="Until (optional, several days)"
          type="date"
          value={dateTo}
          onChange={setDateTo}
          error={fields.dateTo}
        />
        <TextInput label="From" type="time" value={start} onChange={setStart} />
        <TextInput
          label="To"
          type="time"
          value={end}
          onChange={setEnd}
          error={fields.endTime}
          hint="00:00 to 23:59 = whole day"
        />
      </div>
      <Select
        label="Type"
        value={kind}
        onChange={(v) => setKind(v as Block["kind"])}
        options={[
          { value: "hold", label: "Private hold" },
          { value: "closure", label: "Closure" },
          { value: "maintenance", label: "Maintenance" },
          { value: "other", label: "Other" },
        ]}
      />
      <TextInput
        label="Note (staff only)"
        value={reason}
        onChange={setReason}
        maxLength={300}
      />
      {conflicts && (
        <div
          className="rounded-lg border border-[#fedf89] bg-[#fffaeb] p-3 text-sm text-[#93370d]"
          role="alert"
        >
          <p className="font-semibold">
            These bookings are already in that time:
          </p>
          <ul className="mt-1 list-disc pl-5">
            {conflicts.map((c) => (
              <li key={c.reference}>
                {c.reference} · {c.name} · {c.room} · {formatDay(c.date)}
              </li>
            ))}
          </ul>
          <p className="mt-2">
            Move or cancel them first, or block anyway (they stay booked).
          </p>
          <Button
            className="mt-2"
            variant="danger"
            busy={busy}
            onClick={() => block(true)}
          >
            Block anyway
          </Button>
        </div>
      )}
      <div className="flex justify-end">
        <Button variant="primary" busy={busy} onClick={() => block(false)}>
          <Lock className="size-4" aria-hidden /> Block this time
        </Button>
      </div>
    </div>
  );
}

function BlockModal({
  block,
  byId,
  onClose,
  onDeleted,
}: {
  block: Block | null;
  byId: Map<string, CalendarResource>;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const confirm = useConfirm();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  async function remove() {
    if (!block) return;
    if (
      !(await confirm({
        title: "Remove this block?",
        message: "The time becomes bookable again.",
        confirmLabel: "Remove block",
        danger: true,
      }))
    )
      return;
    setBusy(true);
    try {
      await del(`/blocks/${block.id}`);
      toast("success", "Block removed.");
      onDeleted();
    } catch (e) {
      toast("error", errorText(e, "Could not remove the block."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal title="Blocked time" open={!!block} onClose={onClose}>
      {block && (
        <div className="space-y-3">
          <dl className="grid grid-cols-[8rem_1fr] gap-y-1 text-sm">
            <dt className="text-ink-muted">What</dt>
            <dd className="capitalize">
              {block.kind === "hold" ? "Private hold" : block.kind}
            </dd>
            <dt className="text-ink-muted">Room</dt>
            <dd>
              {block.roomId
                ? (byId.get(block.roomId)?.name ?? block.roomId)
                : "Everything (studio closed)"}
            </dd>
            <dt className="text-ink-muted">When</dt>
            <dd>
              {formatDay(block.date)}, {ampm(toMin(block.startTime))} –{" "}
              {ampm(toMin(block.endTime))}
            </dd>
            <dt className="text-ink-muted">Note</dt>
            <dd>{block.reason || "—"}</dd>
            <dt className="text-ink-muted">By</dt>
            <dd>{block.user?.name ?? "—"}</dd>
          </dl>
          <div className="flex justify-end">
            <Button variant="danger" busy={busy} onClick={remove}>
              <Trash2 className="size-4" aria-hidden /> Remove block
            </Button>
          </div>
        </div>
      )}
    </Modal>
  );
}

