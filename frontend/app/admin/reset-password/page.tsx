"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/admin/client";
import { checkPassword } from "@/lib/admin/format";
import { AuthCard } from "@/components/admin/AuthCard";

export default function ResetPasswordPage() {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    document.title = "Choose a new password · Kyyba CMS";
  }, []);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const token = new URLSearchParams(window.location.search).get("token") ?? "";
    if (!token) return setError("This reset link is incomplete. Request a new one.");
    const weak = checkPassword(password);
    if (weak) return setError(weak);
    if (password !== confirm) return setError("The two passwords do not match.");
    setBusy(true);
    try {
      await api("POST", "/auth/reset-password", { token, newPassword: password });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Reset failed.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard title="Choose a new password">
      {done ? (
        <p role="status" className="rounded-lg border border-leaf-500/30 bg-leaf-50 p-3 text-sm">
          Your password has been changed. <Link href="/admin/login/">Sign in</Link>.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <p className="text-sm text-ink-muted">At least 12 characters with upper- and lower-case letters and a number.</p>
          {error && (
            <p role="alert" className="text-sm font-medium text-[#b42318]">
              {error}{" "}
              {/expired|invalid|used/i.test(error) && <Link href="/admin/forgot-password/">Request a new link</Link>}
            </p>
          )}
          <div>
            <label htmlFor="pw" className="mb-1 block text-sm font-semibold">
              New password
            </label>
            <input id="pw" type="password" autoComplete="new-password" className="field-input" value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <div>
            <label htmlFor="pw2" className="mb-1 block text-sm font-semibold">
              Confirm password
            </label>
            <input id="pw2" type="password" autoComplete="new-password" className="field-input" value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          <button className="btn-primary w-full" disabled={busy}>
            {busy ? "Saving…" : "Save password"}
          </button>
        </form>
      )}
    </AuthCard>
  );
}
