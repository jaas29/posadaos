import type { ReactNode } from "react";
import { cn } from "./cn";

export function Badge({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-medium",
        className ?? "border-stone-300 bg-stone-100 text-stone-700",
      )}
    >
      {children}
    </span>
  );
}
