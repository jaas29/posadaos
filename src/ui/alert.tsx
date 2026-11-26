import type { ReactNode } from "react";
import { cn } from "./cn";

const TONES = {
  warning: "border-attention bg-attention-surface text-attention",
  error: "border-red-200 bg-red-50 text-red-900",
  success: "border-positive bg-positive-surface text-positive",
  info: "border-stone-200 bg-white text-stone-800",
} as const;

export function Alert({
  tone = "info",
  title,
  children,
}: {
  tone?: keyof typeof TONES;
  title?: string;
  children?: ReactNode;
}) {
  return (
    <div
      role={tone === "error" ? "alert" : "status"}
      className={cn("rounded-control border px-4 py-3 text-sm", TONES[tone])}
    >
      {title ? <p className="font-semibold">{title}</p> : null}
      {children ? <div className={title ? "mt-1" : undefined}>{children}</div> : null}
    </div>
  );
}
