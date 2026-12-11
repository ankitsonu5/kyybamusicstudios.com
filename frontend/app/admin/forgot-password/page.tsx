"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/admin/client";
import { AuthCard } from "@/components/admin/AuthCard";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    document.title = "Reset password · Kyyba CMS";
  }, []);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) return setError("Enter a valid email address.");
    setBusy(true);
    setError("");
    try {
      await api("POST", "/auth/forgot-password", { email: email.trim() });
      setSent(true);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Request failed. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthCard title="Reset password">
      {sent ? (
        <p role="status" className="rounded-lg border border-leaf-500/30 bg-leaf-50 p-3 text-sm">
          If <strong>{email.trim()}</strong> belongs to an account, we have emailed a link to choose a new password. The link is
          valid for 30 minutes.
        </p>
      ) : (
        <form onSubmit={submit} className="space-y-4" noValidate>
          <p className="text-sm text-ink-muted">Enter your admin email address. If it belongs to an account, we will email a reset link valid for 30 minutes.</p>
          {error && (
            <p role="alert" className="text-sm font-medium text-[#b42318]">
              {error}
            </p>
          )}
          <div>
            <label htmlFor="email" className="mb-1 block text-sm font-semibold">
              Email
            </label>
            <input id="email" type="email" autoComplete="username" required className="field-input" value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          <button className="btn-primary w-full" disabled={busy}>
            {busy ? "Sending…" : "Send reset link"}
          </button>
        </form>
      )}
      <p className="text-center text-sm">
        <Link href="/admin/login/">Back to sign in</Link>
      </p>
    </AuthCard>
  );
}
