"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { RequirePermission, useMe } from "@/components/admin/AdminShell";
import { Badge, Button, ErrorNote, Modal, PageTitle, Select, Spinner, TextInput, useConfirm, useToast } from "@/components/admin/ui";
import { ApiError, errorText, patch, post as apiPost } from "@/lib/admin/client";
import { checkPassword, formatDate, ROLE_LABELS } from "@/lib/admin/format";
import { useResource } from "@/lib/admin/hooks";
import type { AdminUser, Role } from "@/lib/admin/types";

const ROLE_HELP: Record<Role, string> = {
  admin: "Everything: content, bookings, booking emails, users and the activity log.",
  editor: "Content only: posts, pages, categories, media, redirects, header & footer and blog settings.",
};
const ROLES: Role[] = ["editor", "admin"];

export default function UsersPage() {
  return (
    <RequirePermission perm="users">
      <Users />
    </RequirePermission>
  );
}

function Users() {
  const me = useMe();
  const { data: raw, error, reload } = useResource<AdminUser[] | { items: AdminUser[] }>("/users");
  const data = raw ? (Array.isArray(raw) ? raw : raw.items) : null;
  const [form, setForm] = useState<{ name: string; email: string; role: Role; password: string } | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  const confirm = useConfirm();
  if (error) return <ErrorNote error={error} onRetry={reload} />;
  if (!data) return <Spinner />;

  const update = async (u: AdminUser, body: Partial<Pick<AdminUser, "name" | "role" | "active">>, msg: string) => {
    try {
      await patch(`/users/${u.id}`, body);
      toast("success", msg);
      reload();
    } catch (e) {
      toast("error", errorText(e, "Could not update the user."));
      reload();
    }
  };

  async function create() {
    if (!form) return;
    const e: Record<string, string> = {};
    if (!form.name.trim()) e.name = "Enter a name.";
    if (!/^\S+@\S+\.\S+$/.test(form.email.trim())) e.email = "Enter a valid email address.";
    const weak = checkPassword(form.password);
    if (weak) e.password = weak;
    setErrors(e);
    if (Object.keys(e).length) return;
    setBusy(true);
    try {
      await apiPost("/users", { ...form, name: form.name.trim(), email: form.email.trim().toLowerCase() });
      toast("success", `Account created for ${form.email.trim()}. Share the temporary password privately.`);
      setForm(null);
      reload();
    } catch (err) {
      if (err instanceof ApiError) setErrors({ ...err.fieldMap(), _: err.message });
      else setErrors({ _: "Could not create the user." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageTitle
        title="Users & roles"
        description="Give each person their own account. Passwords are never shown; people can reset theirs from the sign-in screen."
        actions={
          <Button
            variant="primary"
            onClick={() => {
              setForm({ name: "", email: "", role: "editor", password: "" });
              setErrors({});
            }}
          >
            <Plus className="size-4" aria-hidden /> Add user
          </Button>
        }
      />
      <ul className="mb-6 grid gap-2 text-sm sm:grid-cols-2">
        {ROLES.map((r) => (
          <li key={r} className="rounded-lg border border-line bg-white p-3">
            <strong>{ROLE_LABELS[r]}:</strong> {ROLE_HELP[r]}
          </li>
        ))}
      </ul>
      <div className="overflow-x-auto rounded-xl border border-line bg-white">
        <table className="w-full text-left text-sm">
          <thead className="border-b border-line bg-surface text-xs text-ink-muted uppercase">
            <tr>
              <th className="px-4 py-3">Name</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Status</th>
              <th className="hidden px-4 py-3 md:table-cell">Last sign-in</th>
              <th className="px-4 py-3">
                <span className="sr-only">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {data.map((u) => {
              const self = u.id === me.user.id;
              return (
                <tr key={u.id} className={`border-b border-line last:border-0 ${u.active ? "" : "bg-surface"}`}>
                  <td className="px-4 py-3">
                    <span className="font-semibold">{u.name}</span>
                    {self && <span className="ml-1 text-xs text-ink-muted">(you)</span>}
                    <div className="text-xs text-ink-muted">{u.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    {self ? (
                      ROLE_LABELS[u.role]
                    ) : (
                      <select
                        aria-label={`Role for ${u.name}`}
                        className="field-input min-h-9 w-auto py-1"
                        value={u.role}
                        onChange={async (e) => {
                          const role = e.target.value as Role;
                          if (
                            !(await confirm({
                              title: `Make ${u.name} ${role === "admin" ? "an admin" : "an editor"}?`,
                              message: ROLE_HELP[role],
                              confirmLabel: "Change role",
                            }))
                          )
                            return reload();
                          await update(u, { role }, "Role updated.");
                        }}
                      >
                        {ROLES.map((r) => (
                          <option key={r} value={r}>
                            {ROLE_LABELS[r]}
                          </option>
                        ))}
                      </select>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <Badge value={u.active ? "active" : "inactive"} label={u.active ? "Active" : "Deactivated"} />
                  </td>
                  <td className="hidden px-4 py-3 whitespace-nowrap text-ink-muted md:table-cell">{u.lastLoginAt ? formatDate(u.lastLoginAt) : "Never"}</td>
                  <td className="px-4 py-3 text-right whitespace-nowrap">
                    {!self && (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={async () => {
                            if (
                              !(await confirm({
                                title: `Sign out ${u.name} everywhere?`,
                                message: "All of their open sessions end. They can sign in again with their password.",
                                confirmLabel: "Sign out",
                              }))
                            )
                              return;
                            try {
                              await apiPost(`/users/${u.id}/sign-out`);
                              toast("success", `${u.name} was signed out everywhere.`);
                            } catch (e) {
                              toast("error", errorText(e, "Could not sign the user out."));
                            }
                          }}
                        >
                          Sign out
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          className={u.active ? "text-[#b42318] hover:bg-[#fef3f2]" : ""}
                          onClick={async () => {
                            if (
                              u.active &&
                              !(await confirm({
                                title: `Deactivate ${u.name}?`,
                                message: "They are signed out and can no longer sign in. Their content is kept, and you can reactivate them later.",
                                danger: true,
                                confirmLabel: "Deactivate",
                              }))
                            )
                              return;
                            await update(u, { active: !u.active }, u.active ? `${u.name} was deactivated.` : `${u.name} was reactivated.`);
                          }}
                        >
                          {u.active ? "Deactivate" : "Reactivate"}
                        </Button>
                      </>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-ink-muted">You cannot change your own role or deactivate yourself, and there must always be at least one active admin.</p>
      <Modal title="Add user" open={!!form} onClose={() => setForm(null)}>
        {form && (
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              void create();
            }}
            noValidate
          >
            {errors._ && <ErrorNote error={errors._} />}
            <TextInput label="Full name" value={form.name} onChange={(v) => setForm({ ...form, name: v })} error={errors.name} required />
            <TextInput label="Email" type="email" value={form.email} onChange={(v) => setForm({ ...form, email: v })} error={errors.email} required />
            <Select
              label="Role"
              value={form.role}
              onChange={(v) => setForm({ ...form, role: v as Role })}
              options={ROLES.map((r) => ({ value: r, label: ROLE_LABELS[r] }))}
              hint={ROLE_HELP[form.role]}
              error={errors.role}
            />
            <TextInput
              label="Temporary password"
              type="text"
              value={form.password}
              onChange={(v) => setForm({ ...form, password: v })}
              error={errors.password}
              mono
              hint="At least 12 characters with upper- and lower-case letters and a number. Share it privately and ask them to change it under My account after signing in."
            />
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
                let pw = "";
                do pw = Array.from(crypto.getRandomValues(new Uint32Array(16)), (b) => chars[b % chars.length]).join("");
                while (checkPassword(pw));
                setForm({ ...form, password: pw });
              }}
            >
              Generate a strong password
            </Button>
            <div className="flex justify-end gap-2 pt-2">
              <Button onClick={() => setForm(null)}>Cancel</Button>
              <Button type="submit" variant="primary" busy={busy}>
                Create user
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
