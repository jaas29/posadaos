import { formatLocalDate } from "@/contracts/dates";
import type { Actor } from "@/contracts/access";
import { authorize } from "@/modules/access";
import { CHANNEL_LABELS, type Channel, type LinkedStay } from "@/modules/messaging";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import type { ChannelMode, ChannelRuntimeMode } from "./channel-modes";

export function formatInstant(iso: string | null, timeZone: string) {
  if (!iso) return "—";
  return new Intl.DateTimeFormat("es-CR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone,
  }).format(new Date(iso));
}

export function stayLabel(stay: LinkedStay) {
  const dates =
    stay.arrival && stay.departure
      ? `${formatLocalDate(stay.arrival)} → ${formatLocalDate(stay.departure)}`
      : "sin fechas activas";
  return `${stay.code} · ${dates}`;
}

const MODE_BADGE: Record<ChannelRuntimeMode, { label: string; className: string }> = {
  simulator: { label: "Simulador local", className: "border-amber-300 bg-amber-50 text-amber-900" },
  local: { label: "Modo local", className: "border-sky-300 bg-sky-50 text-sky-900" },
  sandbox: { label: "Sandbox", className: "border-violet-300 bg-violet-50 text-violet-900" },
  live: { label: "En vivo", className: "border-emerald-300 bg-emerald-50 text-emerald-900" },
};

export function ChannelBadge({ channel, mode }: { channel: Channel; mode?: ChannelMode }) {
  const configured = mode?.state === "configured" ? MODE_BADGE[mode.mode] : null;
  return (
    <span
      className="inline-flex flex-wrap items-center gap-1"
      data-channel={channel}
      data-mode={mode?.state === "configured" ? mode.mode : "unconfigured"}
    >
      <Badge>{CHANNEL_LABELS[channel]}</Badge>
      {configured ? (
        <Badge className={configured.className}>{configured.label}</Badge>
      ) : (
        <Badge className="border-amber-300 bg-amber-50 text-amber-900">No conectado</Badge>
      )}
    </span>
  );
}

export function MessagesDenied({ actor }: { actor: Actor }) {
  if (authorize(actor, "messages.view")) return null;
  return (
    <div data-testid="messages-denied">
      <Alert tone="error" title="Acceso no permitido">
        Su rol no tiene acceso a los mensajes de este hotel.
      </Alert>
    </div>
  );
}
