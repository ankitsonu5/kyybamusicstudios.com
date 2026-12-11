"use client";

import { useState } from "react";
import { RequirePermission, useMe } from "@/components/admin/AdminShell";
import { Button, ErrorNote, PageTitle, Panel, TextInput, useToast } from "@/components/admin/ui";
import { errorText, post } from "@/lib/admin/client";
import { checkPassword, ROLE_LABELS } from "@/lib/admin/format";

export default function AccountPage() {
  return (
    <RequirePermission>
      <AccountScreen />
    </RequirePermission>
  );
}

function AccountScreen() {
  const me = useMe();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [confirm, setConfirm] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const toast = useToast();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr("");
    if (!current) return setErr("Enter your current password.");
    const weak = checkPassword(next);
    if (weak) return setErr(weak);
    if (next !== confirm) return setErr("The new passwords do not match.");
    setBusy(true);
    try {
      await post("/auth/change-password", { currentPassword: current, newPassword: next });
      setCurrent("");
      setNext("");
      setConfirm("");
      toast("success", "Password changed. You were signed out on your other devices.");
    } catch (e) {
      setErr(errorText(e, "Could not change the password."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <PageTitle title="My account" description={`${me.user.name} · ${me.user.email} · ${ROLE_LABELS[me.user.role]}`} />
      <Panel title="Change password" className="max-w-lg">
        <form className="space-y-3" onSubmit={submit} noValidate>
          {err && <ErrorNote error={err} />}
          <TextInput label="Current password" type="password" value={current} onChange={setCurrent} />
          <TextInput label="New password" type="password" value={next} onChange={setNext} hint="At least 12 characters with upper- and lower-case letters and a number." />
          <TextInput label="Confirm new password" type="password" value={confirm} onChange={setConfirm} />
          <Button type="submit" variant="primary" busy={busy}>
            Change password
          </Button>
          <p className="text-xs text-ink-muted">Changing your password signs you out on your other devices. You stay signed in here.</p>
        </form>
      </Panel>
    </>
  );
}
