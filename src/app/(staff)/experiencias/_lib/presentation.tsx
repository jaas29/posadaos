import { Alert } from "@/ui/alert";
import { PageHeader } from "@/ui/workspace";
import {
  CHARGE_STATE_LABELS,
  STATUS_LABELS,
  type BookingStatus,
  type ChargeState,
} from "@/modules/experiences";
import { StateLabel, type StateTone } from "@/ui/workspace";

const STATUS_TONE: Record<BookingStatus, StateTone> = {
  requested: "attention",
  confirmed: "positive",
  declined: "critical",
  cancelled: "neutral",
};
export function BookingState({
  status,
  marker = true,
}: {
  status: BookingStatus;
  marker?: boolean;
}) {
  return (
    <StateLabel tone={STATUS_TONE[status]}>
      <span data-testid={marker ? "booking-status" : undefined} data-status={status}>
        {STATUS_LABELS[status]}
      </span>
    </StateLabel>
  );
}
export function ChargeLabel({ state, marker = true }: { state: ChargeState; marker?: boolean }) {
  return (
    <StateLabel
      tone={state === "pending" ? "attention" : state === "posted" ? "information" : "neutral"}
    >
      <span data-testid={marker ? "charge-state" : undefined} data-state={state}>
        {CHARGE_STATE_LABELS[state]}
      </span>
    </StateLabel>
  );
}

export function ExperienceError({ title, message }: { title: string; message: string }) {
  return (
    <div className="space-y-6">
      <PageHeader title={title} back={{ href: "/experiencias", label: "Experiencias" }} />
      <Alert tone="error">{message}</Alert>
    </div>
  );
}

/** Wrap only between formatted groups; never split a decimal or lose integer precision. */
export function MoneyText({ value }: { value: string }) {
  return (
    <>
      {value.split(/\s+/).map((part, index) => (
        <span key={index}>
          {index ? " " : null}
          <span className="inline-block whitespace-nowrap">{part}</span>
        </span>
      ))}
    </>
  );
}
