import type {
  InputHTMLAttributes,
  ReactNode,
  SelectHTMLAttributes,
  TextareaHTMLAttributes,
} from "react";
import { Children, cloneElement, isValidElement } from "react";
import { cn } from "./cn";

const CONTROL =
  "block w-full rounded-control border border-stone-300 bg-white px-3 py-2 text-sm text-stone-900 placeholder:text-stone-500 aria-invalid:border-red-600";

export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor: string;
  hint?: string;
  error?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <label htmlFor={htmlFor} className="block text-sm font-medium text-stone-700">
        {label}
      </label>
      {Children.map(children, (child) => {
        if (
          !isValidElement<{
            id?: string;
            "aria-describedby"?: string;
            "aria-invalid"?: boolean | "true" | "false";
          }>(child) ||
          child.props.id !== htmlFor
        )
          return child;
        const descriptions = [
          child.props["aria-describedby"],
          hint && !error ? `${htmlFor}-hint` : undefined,
          error ? `${htmlFor}-error` : undefined,
        ].filter(Boolean);
        return cloneElement(child, {
          "aria-describedby":
            [...new Set(descriptions.join(" ").split(" ").filter(Boolean))].join(" ") || undefined,
          "aria-invalid": error ? true : child.props["aria-invalid"],
        });
      })}
      {hint && !error ? (
        <p id={`${htmlFor}-hint`} className="text-xs text-stone-500">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={`${htmlFor}-error`} className="text-xs text-red-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function Input({ className, ...props }: InputHTMLAttributes<HTMLInputElement>) {
  return <input className={cn(CONTROL, "min-h-11", className)} {...props} />;
}

export function Select({ className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select className={cn(CONTROL, "min-h-11", className)} {...props} />;
}

export function Textarea({ className, ...props }: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea className={cn(CONTROL, className)} {...props} />;
}
