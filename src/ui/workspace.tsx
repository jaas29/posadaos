import type { ReactNode } from "react";
import Link from "next/link";
import type { Route } from "next";
import { cn } from "./cn";
import { Button, buttonClass } from "./button";
import { Alert } from "./alert";

export interface PageHeaderProps {
  title: string;
  description?: ReactNode;
  eyebrow?: string;
  actions?: ReactNode;
  back?: { href: Route; label: string };
}
export function PageHeader({ title, description, eyebrow, actions, back }: PageHeaderProps) {
  return (
    <header className="ui-page-header">
      <div className="min-w-0">
        {back ? (
          <Link href={back.href} className="mb-3 inline-block text-sm text-brand-700 underline">
            ← {back.label}
          </Link>
        ) : null}
        {eyebrow ? (
          <p className="mb-2 text-xs font-medium tracking-wider text-stone-500">{eyebrow}</p>
        ) : null}
        <h1>{title}</h1>
        {description ? <div className="mt-2 text-sm text-stone-600">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}
export function ListToolbar({
  children,
  summary,
  actions,
}: {
  children: ReactNode;
  summary?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div>
      <div className="ui-toolbar">
        {children}
        {actions ? <div className="ml-auto flex flex-wrap gap-2">{actions}</div> : null}
      </div>
      {summary ? <p className="mb-3 text-xs text-stone-600">{summary}</p> : null}
    </div>
  );
}
/** Caller supplies native thead/tbody. An empty or failed state replaces the table explicitly. */
export function DataTableFrame({
  caption,
  children,
  state,
  pagination,
  className,
}: {
  caption: string;
  children?: ReactNode;
  state?: ReactNode;
  pagination?: ReactNode;
  className?: string;
}) {
  return (
    <div className={className}>
      {state ? (
        <div className="border-y border-stone-200 py-6">{state}</div>
      ) : (
        <div className="ui-table-scroll" role="region" aria-label={caption} tabIndex={0}>
          <table className="ui-table">
            <caption>{caption}</caption>
            {children}
          </table>
        </div>
      )}
      {pagination ? (
        <div className="flex flex-wrap items-center justify-between gap-3 py-4">{pagination}</div>
      ) : null}
    </div>
  );
}
export type StateTone = "neutral" | "positive" | "attention" | "critical" | "information";
const TONES: Record<StateTone, string> = {
  neutral: "bg-stone-100 text-stone-700",
  positive: "bg-positive-surface text-positive",
  attention: "bg-attention-surface text-attention",
  critical: "bg-critical-surface text-critical",
  information: "bg-information-surface text-information",
};
/** Tone is presentation only; callers map domain values to explicit Spanish text. */
export function StateLabel({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: StateTone;
}) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-sm px-2 py-1 text-xs font-medium",
        TONES[tone],
      )}
    >
      {children}
    </span>
  );
}
export function RoomMarker({ code, label }: { code: string | null; label?: string }) {
  return (
    <span
      title={label}
      className="inline-flex min-h-8 min-w-10 items-center justify-center rounded-control border border-stone-300 bg-white px-2 text-sm font-semibold"
    >
      {code ?? "Sin asignar"}
    </span>
  );
}
export interface SectionLink {
  href: Route;
  label: string;
  current?: boolean;
}
export function SectionNav({
  items,
  label = "Secciones del registro",
}: {
  items: SectionLink[];
  label?: string;
}) {
  return (
    <nav aria-label={label} className="ui-section-nav">
      {items.map((item) => (
        <Link key={item.href} href={item.href} aria-current={item.current ? "location" : undefined}>
          {item.label}
        </Link>
      ))}
    </nav>
  );
}
export interface RecordHeaderProps extends PageHeaderProps {
  identity?: ReactNode;
  status?: ReactNode;
  reference?: string;
}
export function RecordHeader({ identity, status, reference, ...header }: RecordHeaderProps) {
  return (
    <div>
      <PageHeader {...header} />
      <div className="mb-6 flex flex-wrap items-center gap-4">
        {identity}
        {status}
        {reference ? <span className="text-sm text-stone-600">{reference}</span> : null}
      </div>
    </div>
  );
}
export function FormActions({
  pending = false,
  submitLabel = "Guardar",
  pendingLabel = "Guardando…",
  cancel,
  children,
  disabled = false,
}: {
  pending?: boolean;
  submitLabel?: string;
  pendingLabel?: string;
  cancel?: { href: Route; label?: string };
  children?: ReactNode;
  disabled?: boolean;
}) {
  return (
    <div className="ui-form-actions">
      <Button type="submit" disabled={pending || disabled}>
        {pending ? pendingLabel : submitLabel}
      </Button>
      {cancel ? (
        <Link href={cancel.href} className={buttonClass("secondary")}>
          {cancel.label ?? "Cancelar"}
        </Link>
      ) : null}
      {children}
    </div>
  );
}
/** Stable outcomes: never infers success from the absence of an error. */
export function Outcome({
  tone,
  title,
  children,
}: {
  tone: "error" | "success" | "info" | "warning";
  title?: string;
  children: ReactNode;
}) {
  return (
    <Alert tone={tone} title={title}>
      {children}
    </Alert>
  );
}
export interface MetricItem {
  label: string;
  value: string | null;
  unit?: string;
  coverage?: string;
}
export function MetricLine({ items }: { items: MetricItem[] }) {
  return (
    <dl className="ui-metric-line">
      {items.map((item) => (
        <div key={item.label}>
          <dt className="text-xs text-stone-600">{item.label}</dt>
          <dd>
            {item.value ?? "Desconocido"}
            {item.value !== null && item.unit ? (
              <span className="ml-2 text-sm font-medium">{item.unit}</span>
            ) : null}
            {item.coverage ? (
              <p className="mt-1 text-xs font-normal text-stone-500">{item.coverage}</p>
            ) : null}
          </dd>
        </div>
      ))}
    </dl>
  );
}
