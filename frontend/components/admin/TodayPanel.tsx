"use client";

import Link from "next/link";
import { Badge, Panel } from "@/components/admin/ui";
import { formatDay } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import { ampm, bookingHref, toMin, type FullRow } from "@/lib/admin/schedule";

type Today = { today: string; sessions: FullRow[]; upcoming: FullRow[]; newLeads: number };

function SessionList({ items, withDate }: { items: FullRow[]; withDate?: boolean }) {
  return (
    <ul className="divide-y divide-line text-sm">
      {items.map((b) => (
        <li key={`${b.source}-${b.id}`} className="flex items-center justify-between gap-3 py-2">
          <Link href={bookingHref(b)} className="min-w-0 font-medium text-ink">
            <span className="block truncate">
              {withDate && `${formatDay(b.date)} · `}
              {ampm(toMin(b.startTime))}–{ampm(toMin(b.endTime))} · {b.name}
            </span>
            <span className="text-xs font-normal text-ink-muted">
              {b.room}
              {b.attendees > 1 && ` · ${b.attendees} attendees`} · {b.reference}
            </span>
          </Link>
          <Badge value={b.status} />
        </li>
      ))}
    </ul>
  );
}

/** Dashboard: today's sessions, the next 7 days and new leads. */
export function TodayPanel() {
  const { data } = useResource<Today>("/schedule/today");
  return (
    <>
      <Panel
        title={data ? `Today · ${formatDay(data.today)}` : "Today"}
        actions={
          <Link href="/admin/calendar/?view=day" className="text-sm">
            Calendar
          </Link>
        }
      >
        {!data ? (
          <p className="text-sm text-ink-muted">Loading…</p>
        ) : data.sessions.length === 0 ? (
          <p className="text-sm text-ink-muted">No sessions today.</p>
        ) : (
          <SessionList items={data.sessions} />
        )}
        {data && data.newLeads > 0 && (
          <p className="mt-3 rounded-lg bg-[#fffaeb] p-2 text-sm text-[#93370d]">
            <Link href="/admin/form-submissions/?status=new">
              {data.newLeads} new website message{data.newLeads === 1 ? "" : "s"}
            </Link>{" "}
            waiting for a reply.
          </p>
        )}
      </Panel>
      <Panel
        title="Next 7 days"
        actions={
          <Link href="/admin/calendar/?view=week" className="text-sm">
            Week view
          </Link>
        }
      >
        {!data ? (
          <p className="text-sm text-ink-muted">Loading…</p>
        ) : data.upcoming.length === 0 ? (
          <p className="text-sm text-ink-muted">Nothing booked yet.</p>
        ) : (
          <SessionList items={data.upcoming.slice(0, 12)} withDate />
        )}
      </Panel>
    </>
  );
}
