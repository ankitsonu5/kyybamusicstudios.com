"use client";

import Link from "next/link";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { AlertTriangle, CheckCircle2, Loader2, X } from "lucide-react";

/* ───────────── Layout ───────────── */

export function PageTitle({
  title,
  description,
  actions,
  back,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  back?: { href: string; label: string };
}) {
  useEffect(() => {
    document.title = `${title} · Kyyba CMS`;
  }, [title]);
  return (
    <div className="mb-6 flex flex-wrap items-start justify-between gap-4">
      <div>
        {back && (
          <Link
            href={back.href}
            className="text-sm text-ink-muted no-underline hover:underline"
          >
            ← {back.label}
          </Link>
        )}
        <h1 className="text-2xl font-bold">{title}</h1>
        {description && (
          <p className="mt-1 max-w-3xl text-[0.95rem] text-ink-muted">
            {description}
          </p>
        )}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Panel({
  title,
  children,
  actions,
  className = "",
}: {
  title?: string;
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return (
    <section
      className={`rounded-xl border border-line bg-white p-5 ${className}`}
    >
      {(title || actions) && (
        <div className="mb-4 flex items-center justify-between gap-2">
          {title && <h2 className="text-base font-semibold">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

/* ───────────── Buttons ───────────── */

type BtnProps = React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "danger" | "ghost";
  busy?: boolean;
  size?: "sm" | "md";
};
export function Button({
  variant = "secondary",
  busy,
  size = "md",
  className = "",
  children,
  disabled,
  ...rest
}: BtnProps) {
  const base =
    "inline-flex items-center justify-center gap-2 rounded-lg font-semibold transition-colors disabled:cursor-not-allowed disabled:opacity-60";
  const sizes =
    size === "sm" ? "min-h-9 px-3 text-sm" : "min-h-10 px-4 text-[0.95rem]";
  const variants = {
    primary: "bg-brand-600 text-white hover:bg-brand-700",
    secondary: "border border-line bg-white text-ink hover:border-ink-muted",
    danger:
      "border border-[#fda29b] bg-white text-[#b42318] hover:bg-[#fef3f2]",
    ghost: "text-ink hover:bg-surface",
  };
  return (
    <button
      type="button"
      className={`${base} ${sizes} ${variants[variant]} ${className}`}
      disabled={disabled || busy}
      {...rest}
    >
      {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
      {children}
    </button>
  );
}

/* ───────────── Form fields ───────────── */

export function Field({
  label,
  hint,
  error,
  children,
  htmlFor,
  required,
}: {
  label: string;
  hint?: ReactNode;
  error?: string;
  children: ReactNode;
  htmlFor?: string;
  required?: boolean;
}) {
  return (
    <div>
      <label htmlFor={htmlFor} className="mb-1 block text-sm font-semibold">
        {label}
        {required && <span className="text-[#b42318]"> *</span>}
      </label>
      {children}
      {hint && !error && <p className="mt-1 text-xs text-ink-muted">{hint}</p>}
      {error && (
        <p className="mt-1 text-sm font-medium text-[#b42318]" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

const inputCls =
  "block min-h-10 w-full rounded-lg border border-[#a1a1aa] bg-white px-3 py-2 text-[0.95rem] focus-visible:border-brand-700 aria-[invalid=true]:border-[#d92d20]";

export function TextInput({
  label,
  value,
  onChange,
  hint,
  error,
  required,
  type = "text",
  maxLength,
  placeholder,
  mono,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: ReactNode;
  error?: string;
  required?: boolean;
  type?: string;
  maxLength?: number;
  placeholder?: string;
  mono?: boolean;
}) {
  const id = useId();
  return (
    <Field
      label={label}
      hint={maxLength && !hint ? `${value?.length ?? 0}/${maxLength}` : hint}
      error={error}
      htmlFor={id}
      required={required}
    >
      <input
        id={id}
        type={type}
        className={`${inputCls} ${mono ? "font-mono text-sm" : ""}`}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        maxLength={maxLength}
        placeholder={placeholder}
        required={required}
      />
    </Field>
  );
}

export function TextArea({
  label,
  value,
  onChange,
  hint,
  error,
  rows = 3,
  maxLength,
  required,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  hint?: ReactNode;
  error?: string;
  rows?: number;
  maxLength?: number;
  required?: boolean;
}) {
  const id = useId();
  return (
    <Field
      label={label}
      hint={
        hint ?? (maxLength ? `${value?.length ?? 0}/${maxLength}` : undefined)
      }
      error={error}
      htmlFor={id}
      required={required}
    >
      <textarea
        id={id}
        rows={rows}
        className={inputCls}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
        maxLength={maxLength}
      />
    </Field>
  );
}

export function Select({
  label,
  value,
  onChange,
  options,
  hint,
  error,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { value: string; label: string }[];
  hint?: ReactNode;
  error?: string;
  placeholder?: string;
}) {
  const id = useId();
  return (
    <Field label={label} hint={hint} error={error} htmlFor={id}>
      <select
        id={id}
        className={inputCls}
        value={value ?? ""}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={!!error}
      >
        {placeholder !== undefined && <option value="">{placeholder}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function Checkbox({
  label,
  checked,
  onChange,
  hint,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
  hint?: ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-start gap-2">
      <input
        id={id}
        type="checkbox"
        className="mt-1 size-4 accent-brand-600"
        checked={!!checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <div>
        <label htmlFor={id} className="text-[0.95rem] font-medium">
          {label}
        </label>
        {hint && <p className="text-xs text-ink-muted">{hint}</p>}
      </div>
    </div>
  );
}

/** Searchable checkbox list for many-to-many relations. */
export function MultiSelect({
  label,
  value,
  onChange,
  options,
  hint,
}: {
  label: string;
  value: string[];
  onChange: (v: string[]) => void;
  options: { value: string; label: string; note?: string }[];
  hint?: ReactNode;
}) {
  const [q, setQ] = useState("");
  const id = useId();
  const filtered = options.filter((o) =>
    o.label.toLowerCase().includes(q.toLowerCase()),
  );
  const selected = new Set(value ?? []);
  return (
    <fieldset>
      <legend className="mb-1 text-sm font-semibold">{label}</legend>
      {options.length > 8 && (
        <input
          aria-label={`Filter ${label}`}
          className={`${inputCls} mb-2`}
          placeholder="Type to filter…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
      )}
      <div className="max-h-48 space-y-1 overflow-y-auto rounded-lg border border-line p-2">
        {filtered.length === 0 && (
          <p className="p-1 text-sm text-ink-muted">No options.</p>
        )}
        {filtered.map((o) => (
          <label
            key={o.value}
            className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-[0.95rem] hover:bg-surface"
            htmlFor={`${id}-${o.value}`}
          >
            <input
              id={`${id}-${o.value}`}
              type="checkbox"
              className="size-4 accent-brand-600"
              checked={selected.has(o.value)}
              onChange={(e) => {
                const next = new Set(selected);
                if (e.target.checked) next.add(o.value);
                else next.delete(o.value);
                onChange([...next]);
              }}
            />
            {o.label}
            {o.note && (
              <span className="text-xs text-ink-muted">({o.note})</span>
            )}
          </label>
        ))}
      </div>
      {hint && <p className="mt-1 text-xs text-ink-muted">{hint}</p>}
      {selected.size > 0 && (
        <p className="mt-1 text-xs text-ink-muted">{selected.size} selected</p>
      )}
    </fieldset>
  );
}

/* ───────────── Status & misc ───────────── */

const GREEN = "bg-leaf-50 text-leaf-700 border-leaf-500/30";
const AMBER = "bg-[#fffaeb] text-[#b54708] border-[#fedf89]";
const RED = "bg-[#fef3f2] text-[#b42318] border-[#fecdca]";
const BLUE = "bg-[#eff8ff] text-[#175cd3] border-[#b2ddff]";
const GREY = "bg-surface text-ink-muted border-line";
const STATUS_COLORS: Record<string, string> = {
  published: GREEN,
  draft: GREY,
  active: GREEN,
  inactive: GREY,
  paid: GREEN,
  confirmed: GREEN,
  completed: BLUE,
  no_show: RED,
  new: AMBER,
  contacted: BLUE,
  booked: GREEN,
  closed: GREY,
  succeeded: GREEN,
  pending: AMBER,
  pending_payment: AMBER,
  payment_review: RED,
  unpaid: AMBER,
  cancelled: RED,
  canceled: RED,
  expired: GREY,
  failed: RED,
  refunded: BLUE,
  noindex: AMBER,
};
export function Badge({ value, label }: { value: string; label?: string }) {
  const key = value.toLowerCase();
  const text =
    label ??
    key.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
  return (
    <span
      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold whitespace-nowrap ${STATUS_COLORS[key] ?? "border-line bg-surface"}`}
    >
      {text}
    </span>
  );
}

export function Spinner({ label = "Loading…" }: { label?: string }) {
  return (
    <p className="flex items-center gap-2 p-6 text-ink-muted" role="status">
      <Loader2 className="size-5 animate-spin" aria-hidden /> {label}
    </p>
  );
}

export function ErrorNote({
  error,
  onRetry,
}: {
  error: string;
  onRetry?: () => void;
}) {
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-lg border border-[#fda29b] bg-[#fef3f2] p-3 text-[#912018]"
    >
      <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
      <div className="flex-1">{error}</div>
      {onRetry && (
        <Button size="sm" onClick={onRetry}>
          Retry
        </Button>
      )}
    </div>
  );
}

export function Empty({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-line bg-surface p-8 text-center">
      <p className="font-semibold">{title}</p>
      {children && (
        <div className="mt-1 text-sm text-ink-muted">{children}</div>
      )}
    </div>
  );
}

export function Pager({
  page,
  pageCount,
  onPage,
}: {
  page: number;
  pageCount: number;
  onPage: (p: number) => void;
}) {
  if (pageCount <= 1) return null;
  return (
    <nav
      className="mt-4 flex items-center justify-end gap-2"
      aria-label="Pagination"
    >
      <Button size="sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </Button>
      <span className="text-sm text-ink-muted">
        Page {page} of {pageCount}
      </span>
      <Button
        size="sm"
        disabled={page >= pageCount}
        onClick={() => onPage(page + 1)}
      >
        Next
      </Button>
    </nav>
  );
}

/* ───────────── Dialogs & toasts ───────────── */

export function Modal({
  title,
  open,
  onClose,
  children,
  wide,
}: {
  title: string;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog
      ref={ref}
      onClose={onClose}
      className="m-auto max-w-none rounded-xl p-0 text-ink shadow-2xl backdrop:bg-ink/60"
      style={{ width: `min(calc(100% - 2rem), ${wide ? "64rem" : "34rem"})` }}
      aria-labelledby={titleId}
    >
      {open && (
        <div className="flex max-h-[85vh] flex-col">
          <div className="flex items-center justify-between border-b border-line px-5 py-3">
            <h2 id={titleId} className="text-lg font-semibold">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="inline-flex size-9 items-center justify-center rounded-lg hover:bg-surface"
              aria-label="Close dialog"
            >
              <X className="size-5" aria-hidden />
            </button>
          </div>
          <div className="overflow-y-auto p-5">{children}</div>
        </div>
      )}
    </dialog>
  );
}

type ConfirmOpts = {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
};
const ConfirmCtx = createContext<(o: ConfirmOpts) => Promise<boolean>>(
  async () => false,
);
type Toast = { id: number; kind: "success" | "error"; text: string };
const ToastCtx = createContext<(kind: Toast["kind"], text: string) => void>(
  () => undefined,
);

export function AdminProviders({ children }: { children: ReactNode }) {
  const [confirmState, setConfirmState] = useState<
    (ConfirmOpts & { resolve: (v: boolean) => void }) | null
  >(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const confirm = useCallback(
    (o: ConfirmOpts) =>
      new Promise<boolean>((resolve) => setConfirmState({ ...o, resolve })),
    [],
  );
  const toast = useCallback((kind: Toast["kind"], text: string) => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, kind, text }]);
    setTimeout(
      () => setToasts((t) => t.filter((x) => x.id !== id)),
      kind === "error" ? 8000 : 4000,
    );
  }, []);
  const close = (v: boolean) => {
    confirmState?.resolve(v);
    setConfirmState(null);
  };
  return (
    <ConfirmCtx.Provider value={confirm}>
      <ToastCtx.Provider value={toast}>
        {children}
        <Modal
          title={confirmState?.title ?? "Confirm"}
          open={!!confirmState}
          onClose={() => close(false)}
        >
          <div className="text-[0.95rem]">{confirmState?.message}</div>
          <div className="mt-6 flex justify-end gap-2">
            <Button onClick={() => close(false)}>Cancel</Button>
            <Button
              variant={confirmState?.danger ? "danger" : "primary"}
              onClick={() => close(true)}
              autoFocus
            >
              {confirmState?.confirmLabel ?? "Confirm"}
            </Button>
          </div>
        </Modal>
        <div
          className="pointer-events-none fixed right-4 bottom-4 z-[100] flex w-[min(24rem,calc(100%-2rem))] flex-col gap-2"
          aria-live="polite"
        >
          {toasts.map((t) => (
            <div
              key={t.id}
              role={t.kind === "error" ? "alert" : "status"}
              className={`pointer-events-auto flex items-start gap-2 rounded-lg border p-3 shadow-lg ${t.kind === "error" ? "border-[#fda29b] bg-[#fef3f2] text-[#912018]" : "border-leaf-500/40 bg-white text-ink"}`}
            >
              {t.kind === "error" ? (
                <AlertTriangle className="mt-0.5 size-5 shrink-0" aria-hidden />
              ) : (
                <CheckCircle2
                  className="mt-0.5 size-5 shrink-0 text-leaf-700"
                  aria-hidden
                />
              )}
              <span className="text-sm">{t.text}</span>
            </div>
          ))}
        </div>
      </ToastCtx.Provider>
    </ConfirmCtx.Provider>
  );
}

export const useConfirm = () => useContext(ConfirmCtx);
export const useToast = () => useContext(ToastCtx);

/**
 * Warn before leaving a page with unsaved edits: browser reload/close
 * (beforeunload) and clicks on in-app links (sidebar, breadcrumbs…).
 */
export function useUnsavedWarning(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const beforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
    };
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || a.target === "_blank" || a.hasAttribute("download")) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      if (url.pathname === window.location.pathname && url.hash) return;
      if (!window.confirm("You have unsaved changes. Leave this page without saving?")) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", beforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", beforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);
}

export { formatBytes } from "@/lib/admin/format";
