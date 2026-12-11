"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { api, ApiError } from "@/lib/admin/client";
import { AuthCard } from "@/components/admin/AuthCard";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    document.title = "Sign in · Kyyba CMS";
  }, []);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || !password) return setError("Enter your email and password.");
    setBusy(true);
    setError("");
    try {
      await api("POST", "/auth/login", { email: email.trim(), password });
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.href = next && /^\/admin(\/|$)/.test(next) && !next.startsWith("/admin/login") ? next : "/admin/";
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not sign in. Check your connection.");
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Sign in" subtitle="Kyyba Music Studios website admin">
      <form method="post" onSubmit={submit} className="space-y-4" noValidate>
        {error && (
          <p role="alert" className="rounded-lg border border-[#fda29b] bg-[#fef3f2] p-3 text-sm text-[#912018]">
            {error}
          </p>
        )}
        <div>
          <label htmlFor="email" className="mb-1 block text-sm font-semibold">
            Email
          </label>
          <input id="email" type="email" autoComplete="username" required className="field-input" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <div>
          <label htmlFor="password" className="mb-1 block text-sm font-semibold">
            Password
          </label>
          <input
            id="password"
            type="password"
            autoComplete="current-password"
            required
            className="field-input"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
        </div>
        <button type="submit" className="btn-primary w-full" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
        <p className="text-center text-sm">
          <Link href="/admin/forgot-password/">Forgot your password?</Link>
        </p>
      </form>
    </AuthCard>
  );
}
