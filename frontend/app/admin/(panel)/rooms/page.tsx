"use client";

import { useState } from "react";
import { Pencil, Plus } from "lucide-react";
import { RequirePermission, useCan } from "@/components/admin/AdminShell";
import {
  Badge,
  Button,
  Checkbox,
  ErrorNote,
  Modal,
  PageTitle,
  Select,
  Spinner,
  TextArea,
  TextInput,
  useToast,
} from "@/components/admin/ui";
import { ApiError, errorText, patch, post } from "@/lib/admin/client";
import { formatMoney } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import {
  WEEKDAYS,
  ampm,
  hhmm,
  lengthLabel,
  toCents,
  toMin,
  type Resource,
} from "@/lib/admin/schedule";

export default function RoomsPage() {
  return (
    <RequirePermission perm="bookings">
      <Rooms />
    </RequirePermission>
  );
}

const priceText = (r: Resource) =>
  r.kind === "room"
    ? `${formatMoney(r.hourlyRateCents)}/hr · ${r.minHours}–${r.maxHours} h`
    : r.priceCents
      ? `${formatMoney(r.priceCents)}${r.seats > 1 ? " per attendee" : ""}`
      : "Free / on request";

function Rooms() {
  const can = useCan();
  const { data, error, reload } = useResource<Resource[]>("/resources");
  const [edit, setEdit] = useState<Resource | "new" | null>(null);
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Spinner />;
  const groups: [string, Resource[]][] = [
    ["Studio rooms", data.filter((r) => r.kind === "room")],
    [
      "Services (consulting, workshops, events)",
      data.filter((r) => r.kind === "service"),
    ],
  ];
  return (
    <>
      <PageTitle
        title="Rooms & services"
        description="What customers can book on /booking/, with prices, lengths and opening hours. Changes apply immediately. Only admins can change prices."
        actions={
          can("payments") && (
            <Button variant="primary" onClick={() => setEdit("new")}>
              <Plus className="size-4" aria-hidden /> New service
            </Button>
          )
        }
      />
      {groups.map(([title, items]) => (
        <section key={title} className="mb-8">
          <h2 className="mb-3 text-lg font-semibold">{title}</h2>
          <div className="overflow-x-auto rounded-xl border border-line bg-white">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
                <tr>
                  <th className="px-4 py-3">Name</th>
                  <th className="px-4 py-3">Price</th>
                  <th className="hidden px-4 py-3 md:table-cell">
                    Length / seats
                  </th>
                  <th className="hidden px-4 py-3 lg:table-cell">Hours</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-4 py-3">
                    <span className="sr-only">Edit</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {items.map((r) => (
                  <tr key={r.id} className="border-b border-line last:border-0">
                    <td className="px-4 py-3">
                      <span className="flex items-center gap-2 font-semibold">
                        <span
                          className="inline-block size-3 shrink-0 rounded-full"
                          style={{ background: r.color }}
                          aria-hidden
                        />
                        {r.name}
                      </span>
                      <span className="font-mono text-xs text-ink-muted">
                        /booking/?{r.kind === "service" ? "service" : "room"}=
                        {r.id}
                      </span>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {priceText(r)}
                    </td>
                    <td className="hidden px-4 py-3 md:table-cell">
                      {r.kind === "service"
                        ? lengthLabel(r.durationMinutes ?? 60)
                        : "by the hour"}
                      {r.seats > 1 && ` · ${r.seats} seats`}
                      {r.occupiesRoomId && (
                        <div className="text-xs text-ink-muted">
                          Uses{" "}
                          {data.find((x) => x.id === r.occupiesRoomId)?.name ??
                            r.occupiesRoomId}
                        </div>
                      )}
                    </td>
                    <td className="hidden px-4 py-3 lg:table-cell">
                      {ampm(r.openMinute)}–{ampm(r.closeMinute)}
                      <div className="text-xs text-ink-muted">
                        {r.openDays.length === 7
                          ? "Every day"
                          : r.openDays.map((d) => WEEKDAYS[d]).join(", ")}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <Badge
                        value={r.active ? "active" : "inactive"}
                        label={r.active ? "Bookable" : "Hidden"}
                      />
                    </td>
                    <td className="px-4 py-3 text-right">
                      <Button
                        size="sm"
                        onClick={() => setEdit(r)}
                        aria-label={`Edit ${r.name}`}
                      >
                        <Pencil className="size-4" aria-hidden /> Edit
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ))}
      <Modal
        title={edit === "new" ? "New service" : edit ? `Edit ${edit.name}` : ""}
        open={!!edit}
        onClose={() => setEdit(null)}
        wide
      >
        {edit && (
          <ResourceForm
            key={edit === "new" ? "new" : edit.id}
            resource={edit === "new" ? null : edit}
            rooms={data.filter((r) => r.kind === "room")}
            onSaved={() => {
              setEdit(null);
              reload();
            }}
          />
        )}
      </Modal>
    </>
  );
}

function ResourceForm({
  resource,
  rooms,
  onSaved,
}: {
  resource: Resource | null;
  rooms: Resource[];
  onSaved: () => void;
}) {
  const toast = useToast();
  const can = useCan();
  const isNew = !resource;
  const r: Resource = resource ?? {
    id: "",
    kind: "service",
    name: "",
    subtitle: "",
    description: "",
    image: "",
    hourlyRateCents: 0,
    minHours: 1,
    maxHours: 1,
    openMinute: 600,
    closeMinute: 1200,
    capacity: "",
    active: false,
    sortOrder: 50,
    durationMinutes: 60,
    priceCents: null,
    slotStepMinutes: 30,
    openDays: [1, 2, 3, 4, 5, 6],
    color: "#52525b",
    seats: 1,
    occupiesRoomId: null,
  };
  const service = r.kind === "service";
  const [f, setF] = useState({
    id: r.id,
    name: r.name,
    subtitle: r.subtitle,
    description: r.description,
    image: r.image,
    capacity: r.capacity,
    color: r.color || "#52525b",
    active: r.active,
    sortOrder: String(r.sortOrder),
    rate: (r.hourlyRateCents / 100).toFixed(2),
    price: r.priceCents ? (r.priceCents / 100).toFixed(2) : "",
    minHours: String(r.minHours),
    maxHours: String(r.maxHours),
    duration: String(r.durationMinutes ?? 60),
    step: String(r.slotStepMinutes),
    open: hhmm(r.openMinute),
    close: hhmm(r.closeMinute),
    days: r.openDays,
    seats: String(r.seats),
    occupies: r.occupiesRoomId ?? "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const set =
    <K extends keyof typeof f>(k: K) =>
    (v: (typeof f)[K]) =>
      setF({ ...f, [k]: v });

  async function save() {
    const body: Record<string, unknown> = {
      name: f.name,
      subtitle: f.subtitle,
      description: f.description,
      image: f.image,
      capacity: f.capacity,
      color: f.color,
      active: f.active,
      sortOrder: Number(f.sortOrder) || 0,
      slotStepMinutes: Number(f.step),
      openMinute: toMin(f.open),
      closeMinute: f.close === "00:00" ? 1440 : toMin(f.close),
      openDays: [...f.days].sort(),
    };
    if (service) {
      Object.assign(body, {
        durationMinutes: Number(f.duration),
        seats: Number(f.seats) || 1,
        occupiesRoomId: f.occupies || null,
      });
    } else
      Object.assign(body, {
        minHours: Number(f.minHours),
        maxHours: Number(f.maxHours),
      });
    if (can("payments")) {
      if (service) {
        const c = f.price.trim() ? toCents(f.price) : null;
        if (c !== null && !Number.isFinite(c))
          return setErrors({
            priceCents:
              "Enter an amount like 125 or 99.99, or leave empty for free.",
          });
        body.priceCents = c;
      } else {
        const c = toCents(f.rate);
        if (!Number.isFinite(c))
          return setErrors({ hourlyRateCents: "Enter an amount like 125." });
        body.hourlyRateCents = c;
      }
    }
    setBusy(true);
    setErrors({});
    try {
      if (isNew)
        await post("/resources", { ...body, id: f.id, kind: "service" });
      else await patch(`/resources/${r.id}`, body);
      toast("success", "Saved. The booking page uses it right away.");
      onSaved();
    } catch (e) {
      if (e instanceof ApiError) setErrors(e.fields);
      toast("error", errorText(e, "Could not save."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="grid gap-3 sm:grid-cols-2">
        {isNew && (
          <TextInput
            label="Link name (id)"
            value={f.id}
            onChange={set("id")}
            error={errors.id}
            hint="Used in /booking/?service=… — lower-case, dashes"
            mono
            required
          />
        )}
        <TextInput
          label="Name"
          value={f.name}
          onChange={set("name")}
          error={errors.name}
          required
        />
        <TextInput
          label="Short line"
          value={f.subtitle}
          onChange={set("subtitle")}
        />
        <TextInput
          label="Capacity text"
          value={f.capacity}
          onChange={set("capacity")}
          hint="Shown to customers, e.g. “Up to 8 people”"
        />
        <TextInput
          label="Image URL"
          value={f.image}
          onChange={set("image")}
          mono
        />
        <TextInput
          label="Calendar colour"
          type="color"
          value={f.color}
          onChange={set("color")}
          error={errors.color}
        />
      </div>
      <TextArea
        label="Description"
        value={f.description}
        onChange={set("description")}
        rows={3}
        maxLength={2000}
      />

      <fieldset className="rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-semibold">Price & length</legend>
        <div className="grid gap-3 sm:grid-cols-3">
          {service ? (
            <>
              <TextInput
                label={`Price (USD)${Number(f.seats) > 1 ? " per attendee" : ""}`}
                value={f.price}
                onChange={set("price")}
                error={errors.priceCents}
                hint={
                  can("payments")
                    ? "Empty or 0 = free / price on request (no online payment)"
                    : "Only admins can change prices"
                }
                placeholder="Free"
              />
              <Select
                label="Length"
                value={f.duration}
                onChange={set("duration")}
                options={[15, 30, 45, 60, 75, 90, 120, 150, 180, 240].map(
                  (m) => ({ value: String(m), label: lengthLabel(m) }),
                )}
              />
              <TextInput
                label="Attendees per time slot"
                type="number"
                value={f.seats}
                onChange={set("seats")}
                error={errors.seats}
                hint="1 = one-to-one; more = group session"
              />
              <Select
                label="Also uses a studio room"
                value={f.occupies}
                onChange={set("occupies")}
                placeholder="No — its own calendar"
                options={rooms.map((x) => ({ value: x.id, label: x.name }))}
                error={errors.occupiesRoomId}
                hint="e.g. KYYLIVE is filmed in Studio A: it blocks the room while it runs"
              />
            </>
          ) : (
            <>
              <TextInput
                label="Rate per hour (USD)"
                value={f.rate}
                onChange={set("rate")}
                error={errors.hourlyRateCents}
                hint={
                  can("payments") ? undefined : "Only admins can change prices"
                }
              />
              <TextInput
                label="Minimum hours"
                type="number"
                value={f.minHours}
                onChange={set("minHours")}
              />
              <TextInput
                label="Maximum hours"
                type="number"
                value={f.maxHours}
                onChange={set("maxHours")}
                error={errors.maxHours}
              />
            </>
          )}
        </div>
      </fieldset>

      <fieldset className="rounded-lg border border-line p-4">
        <legend className="px-1 text-sm font-semibold">
          Opening hours (online booking)
        </legend>
        <div className="grid gap-3 sm:grid-cols-3">
          <TextInput
            label="Opens"
            type="time"
            value={f.open}
            onChange={set("open")}
          />
          <TextInput
            label="Closes"
            type="time"
            value={f.close}
            onChange={set("close")}
            error={errors.closeMinute}
            hint="00:00 = midnight"
          />
          <Select
            label="Start times every"
            value={f.step}
            onChange={set("step")}
            options={[
              { value: "15", label: "15 minutes" },
              { value: "30", label: "30 minutes" },
              { value: "60", label: "hour" },
            ]}
          />
        </div>
        <div
          className="mt-3 flex flex-wrap gap-3"
          role="group"
          aria-label="Open days"
        >
          {WEEKDAYS.map((d, i) => (
            <Checkbox
              key={d}
              label={d}
              checked={f.days.includes(i)}
              onChange={(on) =>
                set("days")(on ? [...f.days, i] : f.days.filter((x) => x !== i))
              }
            />
          ))}
        </div>
      </fieldset>

      <div className="grid gap-3 sm:grid-cols-2">
        <Checkbox
          label="Bookable on the website"
          checked={f.active}
          onChange={set("active")}
          hint="Hidden ones can still be booked by staff."
        />
        <TextInput
          label="Order"
          type="number"
          value={f.sortOrder}
          onChange={set("sortOrder")}
        />
      </div>
      <div className="flex justify-end">
        <Button variant="primary" busy={busy} onClick={save}>
          Save
        </Button>
      </div>
    </div>
  );
}
