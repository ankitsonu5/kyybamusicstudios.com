"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import {
  BellRing,
  BookOpen,
  Building2,
  CalendarDays,
  CalendarRange,
  Contact,
  ExternalLink,
  FileText,
  FolderTree,
  Gauge,
  History,
  Image as ImageIcon,
  Inbox,
  LayoutTemplate,
  LogOut,
  Mail,
  Menu as MenuIcon,
  Newspaper,
  Route,
  Users,
  X,
} from "lucide-react";
import { api, setCsrf } from "@/lib/admin/client";
import { ROLE_LABELS } from "@/lib/admin/format";
import type { Me, Permission } from "@/lib/admin/types";
import { AdminProviders, Spinner } from "./ui";

/** Placeholder while the session is checked (the screens are rendered hidden meanwhile). */
const LOADING_ME: Me = { user: { id: "", email: "", name: "", role: "editor" }, csrfToken: "", permissions: [] };
const AuthCtx = createContext<Me | null>(null);
const ReadyCtx = createContext(false);
export const useMe = () => useContext(AuthCtx)!;
export const useCan = () => {
  const me = useContext(AuthCtx);
  return (p: Permission) => !!me?.permissions.includes(p);
};

type NavItem = { href: string; label: string; icon: React.ComponentType<{ className?: string }>; perm?: Permission };
const NAV: { title: string; items: NavItem[] }[] = [
  { title: "", items: [{ href: "/admin/", label: "Dashboard", icon: Gauge }] },
  {
    title: "Content",
    items: [
      { href: "/admin/posts/", label: "Blog posts", icon: BookOpen, perm: "content" },
      { href: "/admin/pages/", label: "Pages", icon: FileText, perm: "content" },
      { href: "/admin/categories/", label: "Categories", icon: FolderTree, perm: "content" },
      { href: "/admin/media/", label: "Media library", icon: ImageIcon, perm: "content" },
      { href: "/admin/redirects/", label: "Redirects", icon: Route, perm: "content" },
    ],
  },
  {
    title: "Site",
    items: [
      { href: "/admin/site/header-footer/", label: "Header & footer", icon: LayoutTemplate, perm: "content" },
      { href: "/admin/site/blog/", label: "Blog page", icon: Newspaper, perm: "content" },
      { href: "/admin/site/booking-emails/", label: "Booking emails", icon: Mail, perm: "settings" },
      { href: "/admin/site/booking-reminders/", label: "Booking reminders", icon: BellRing, perm: "settings" },
    ],
  },
  {
    title: "Bookings",
    items: [
      { href: "/admin/calendar/", label: "Calendar", icon: CalendarRange, perm: "bookings" },
      { href: "/admin/bookings/", label: "Bookings", icon: CalendarDays, perm: "bookings" },
      { href: "/admin/customers/", label: "Customers", icon: Contact, perm: "bookings" },
      { href: "/admin/form-submissions/", label: "Leads", icon: Inbox, perm: "bookings" },
      { href: "/admin/rooms/", label: "Rooms & services", icon: Building2, perm: "bookings" },
    ],
  },
  {
    title: "Admin",
    items: [
      { href: "/admin/users/", label: "Users & roles", icon: Users, perm: "users" },
      { href: "/admin/audit/", label: "Activity log", icon: History, perm: "audit" },
    ],
  },
];

const withSlash = (p: string) => (p.endsWith("/") ? p : `${p}/`);

export function AdminShell({ children }: { children: ReactNode }) {
  const [me, setMe] = useState<Me | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);
  const pathname = withSlash(usePathname());
  const router = useRouter();

  useEffect(() => {
    api<Me>("GET", "/auth/me")
      .then((m) => {
        setCsrf(m.csrfToken);
        setMe(m);
      })
      .catch(() => router.replace(`/admin/login/?next=${encodeURIComponent(window.location.pathname)}`));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Close the mobile menu after navigating.
  const [lastPath, setLastPath] = useState(pathname);
  if (lastPath !== pathname) {
    setLastPath(pathname);
    setMobileOpen(false);
  }
  useEffect(() => {
    if (!mobileOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setMobileOpen(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [mobileOpen]);

  const logout = async () => {
    await api("POST", "/auth/logout").catch(() => undefined);
    router.replace("/admin/login/");
  };

  const ready = !!me;
  const session = me ?? LOADING_ME;
  const nav = (
    <nav aria-label="Admin" className="space-y-5 p-3">
      {NAV.map((g) => {
        const items = g.items.filter((i) => !i.perm || session.permissions.includes(i.perm));
        if (!items.length) return null;
        return (
          <div key={g.title || "main"}>
            {g.title && (
              <p className="px-3 pb-1 text-xs font-semibold tracking-wide text-white/60 uppercase">{g.title}</p>
            )}
            <ul className="space-y-0.5">
              {items.map((i) => {
                const active = i.href === "/admin/" ? pathname === "/admin/" : pathname.startsWith(i.href);
                return (
                  <li key={i.href}>
                    <Link
                      href={i.href}
                      aria-current={active ? "page" : undefined}
                      className={`flex min-h-10 items-center gap-2.5 rounded-lg px-3 text-[0.92rem] no-underline ${active ? "bg-white/15 font-semibold text-white shadow-[inset_3px_0_0_var(--color-brand-500)]" : "text-white/80 hover:bg-white/10 hover:text-white"}`}
                    >
                      <i.icon className="size-4 shrink-0" aria-hidden />
                      {i.label}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );

  const brand = (
    <span className="flex items-center gap-2 font-bold text-white">
      <span className="inline-block size-2.5 rounded-full bg-brand-500" aria-hidden />
      Kyyba CMS
    </span>
  );

  // The screens always render (Next.js validates every route segment), hidden
  // until the session is confirmed. Screens that need a permission wait for it
  // (RequirePermission); a signed-out visitor is sent to the sign-in page.
  return (
    <AuthCtx.Provider value={session}>
      <ReadyCtx.Provider value={ready}>
        <AdminProviders>
          {!ready && <Spinner label="Checking your session…" />}
          <div hidden={!ready} className="contents">
            <a
              href="#main"
              className="sr-only z-[60] rounded-lg bg-white px-4 py-2 font-semibold focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
            >
              Skip to content
            </a>
            <div className="flex min-h-dvh bg-surface">
              <aside className="sticky top-0 hidden h-dvh w-64 shrink-0 flex-col overflow-y-auto bg-ink-2 lg:flex">
                <Link href="/admin/" className="block px-6 py-5 text-lg no-underline">
                  {brand}
                </Link>
                {nav}
              </aside>
              {mobileOpen && (
                <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Admin menu">
                  <button className="absolute inset-0 bg-ink/60" aria-label="Close menu" onClick={() => setMobileOpen(false)} />
                  <aside className="absolute inset-y-0 left-0 w-72 overflow-y-auto bg-ink-2">
                    <div className="flex items-center justify-between px-4 py-3">
                      {brand}
                      <button
                        className="inline-flex size-10 items-center justify-center rounded-lg text-white hover:bg-white/10"
                        onClick={() => setMobileOpen(false)}
                        aria-label="Close menu"
                        autoFocus
                      >
                        <X className="size-5" />
                      </button>
                    </div>
                    {nav}
                  </aside>
                </div>
              )}
              <div className="flex min-w-0 flex-1 flex-col">
                <header className="sticky top-0 z-30 flex min-h-14 items-center justify-between gap-3 border-b border-line bg-white px-4 sm:px-6">
                  <div className="flex items-center gap-3">
                    <button
                      className="inline-flex size-10 items-center justify-center rounded-lg border border-line lg:hidden"
                      onClick={() => setMobileOpen(true)}
                      aria-label="Open admin menu"
                      aria-expanded={mobileOpen}
                    >
                      <MenuIcon className="size-5" />
                    </button>
                    <a
                      href="/"
                      target="_blank"
                      rel="noopener"
                      className="inline-flex items-center gap-1 text-sm text-ink-muted no-underline hover:text-ink hover:underline"
                    >
                      View website <ExternalLink className="size-3.5" aria-hidden />
                      <span className="sr-only">(opens in a new tab)</span>
                    </a>
                  </div>
                  <div className="flex items-center gap-3">
                    <Link href="/admin/account/" className="text-right text-sm leading-tight text-ink no-underline hover:underline">
                      <span className="block max-w-40 truncate font-semibold">{session.user.name}</span>
                      <span className="text-xs text-ink-muted">{ROLE_LABELS[session.user.role]}</span>
                    </Link>
                    <button
                      onClick={logout}
                      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-medium hover:bg-surface"
                    >
                      <LogOut className="size-4" aria-hidden /> <span className="hidden sm:inline">Sign out</span>
                      <span className="sm:hidden sr-only">Sign out</span>
                    </button>
                  </div>
                </header>
                <main id="main" tabIndex={-1} className="mx-auto w-full max-w-7xl flex-1 p-4 outline-none sm:p-6">
                  {children}
                </main>
              </div>
            </div>
          </div>
        </AdminProviders>
      </ReadyCtx.Provider>
    </AuthCtx.Provider>
  );
}

/**
 * Renders a screen once the session is confirmed (and, with `perm`, only if the
 * user's role has that permission).
 */
export function RequirePermission({ perm, children }: { perm?: Permission; children: ReactNode }) {
  const can = useCan();
  const ready = useContext(ReadyCtx);
  if (!ready) return null;
  if (perm && !can(perm))
    return (
      <div className="rounded-xl border border-line bg-white p-8 text-center">
        <p className="font-semibold">You do not have access to this screen.</p>
        <p className="mt-1 text-sm text-ink-muted">Ask an admin if you need it.</p>
      </div>
    );
  return <>{children}</>;
}
