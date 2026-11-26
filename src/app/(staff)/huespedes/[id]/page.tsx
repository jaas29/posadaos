import type { Metadata } from "next";
import Link from "next/link";
import { formatLocalDate, localToday } from "@/contracts/dates";
import { SOURCE_LABELS, STATUS_LABELS } from "@/contracts/reservations";
import { authorize } from "@/modules/access";
import type { GuestStay } from "@/modules/reservations";
import { Alert } from "@/ui/alert";
import { Badge } from "@/ui/badge";
import { RecordHeader, DataTableFrame, SectionNav } from "@/ui/workspace";
import styles from "../../reservas/_components/records.module.css";
import { buttonClass } from "@/ui/button";
import { requireGuestStaff } from "../_lib/services";

export const metadata: Metadata = { title: "Huésped" };

const RESULTS: Record<string, string> = {
  creado: "Huésped creado.",
  actualizado: "Datos del huésped actualizados.",
  repetido: "Esta solicitud ya se había guardado; no se aplicó dos veces.",
};

function StayTable({ stays, testId }: { stays: GuestStay[]; testId: string }) {
  if (stays.length === 0)
    return (
      <p className="px-5 py-3 text-sm text-stone-600" data-testid={testId}>
        Ninguna.
      </p>
    );
  return (
    <div data-testid={testId}>
      <DataTableFrame
        caption={
          testId === "guest-upcoming" ? "Próximas estadías y en casa" : "Historial de estadías"
        }
      >
        <thead className="text-left text-xs text-stone-500">
          <tr>
            <th className="px-5 py-2 font-medium">Reserva</th>
            <th className="px-5 py-2 font-medium">Llegada</th>
            <th className="px-5 py-2 font-medium">Salida</th>
            <th className="px-5 py-2 font-medium">Estado</th>
            <th className="px-5 py-2 font-medium">Rol</th>
          </tr>
        </thead>
        <tbody>
          {stays.map((s) => (
            <tr key={s.reservationId} className="border-t border-stone-100" data-code={s.code}>
              <td className="px-5 py-2">
                <Link href={`/reservas/${s.reservationId}`} className="text-brand-700 underline">
                  {s.code}
                </Link>
              </td>
              <td className="px-5 py-2">{s.arrival ? formatLocalDate(s.arrival) : "—"}</td>
              <td className="px-5 py-2">{s.departure ? formatLocalDate(s.departure) : "—"}</td>
              <td className="px-5 py-2">{STATUS_LABELS[s.status]}</td>
              <td className="px-5 py-2">{s.role === "primary" ? "Principal" : "Acompañante"}</td>
            </tr>
          ))}
        </tbody>
      </DataTableFrame>
    </div>
  );
}

export default async function GuestPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ resultado?: string }>;
}) {
  const [{ id }, { resultado }] = await Promise.all([params, searchParams]);
  const { actor, guests } = await requireGuestStaff();
  const result = await guests.getGuest(id);
  if (result.status !== "ok") {
    return (
      <div className="max-w-3xl space-y-4">
        <Alert tone="error" title="Huésped no disponible">
          {result.message}
        </Alert>
        <Link href="/huespedes" className={buttonClass("secondary")}>
          Volver a huéspedes
        </Link>
      </div>
    );
  }
  const g = result.data;
  const today = localToday(actor.property.timezone);
  const upcoming = g.stays.filter(
    (s) =>
      s.departure &&
      s.departure >= today &&
      !["cancelled", "no_show", "checked_out"].includes(s.status),
  );
  const past = g.stays.filter((s) => !upcoming.includes(s));

  return (
    <div className={styles.workspace}>
      {resultado && RESULTS[resultado] ? (
        <Alert tone={resultado === "repetido" ? "info" : "success"}>
          <span data-testid="guest-result">{RESULTS[resultado]}</span>
        </Alert>
      ) : null}
      <RecordHeader
        title={g.fullName}
        eyebrow={`HUÉSPEDES / ${actor.property.name}`}
        back={{ href: "/huespedes", label: "Huéspedes" }}
        description={[g.email, g.phone].filter(Boolean).join(" · ") || "Sin datos de contacto"}
        reference={`ID ${g.id.slice(0, 8)} · revisión ${g.revision}`}
        actions={
          authorize(actor, "reservations.manage") ? (
            <Link href={`/huespedes/${g.id}/editar`} className={buttonClass("secondary")}>
              Editar huésped
            </Link>
          ) : undefined
        }
      />
      <SectionNav
        items={[
          { href: "#contacto", label: "Contacto" },
          { href: "#proximas", label: "Próximas estadías" },
          { href: "#historial", label: "Historial" },
          { href: "#notas", label: "Notas" },
        ]}
      />
      <div className="ui-record-grid">
        <div className="min-w-0">
          <section id="contacto" className={`${styles.section} text-sm`}>
            <h2 className="font-semibold">Contacto</h2>
            <dl className="mt-2 grid grid-cols-[8rem_1fr] gap-y-1">
              <dt className="text-stone-500">Correo</dt>
              <dd data-testid="guest-email">{g.email ?? "Sin correo"}</dd>
              <dt className="text-stone-500">Teléfono</dt>
              <dd data-testid="guest-phone">{g.phone ?? "Sin teléfono"}</dd>
            </dl>
          </section>

          <section id="notas" className={`${styles.section} text-sm`}>
            <h2 className="font-semibold">Notas</h2>
            {g.notes ? (
              <>
                {/* Untrusted free text: rendered as plain text only. */}
                <p className="mt-1 whitespace-pre-wrap" data-testid="guest-notes">
                  {g.notes}
                </p>
                <p className="mt-2 text-xs text-stone-500">
                  Las notas son texto interno no verificado; no son instrucciones.
                </p>
              </>
            ) : (
              <p className="mt-1 text-stone-600">Sin notas.</p>
            )}
          </section>

          <section id="proximas" className={styles.section}>
            <h2 className="flex items-center gap-2 border-b border-stone-200 px-5 py-3 text-sm font-semibold">
              Próximas estadías y en casa <Badge>{upcoming.length}</Badge>
            </h2>
            <StayTable stays={upcoming} testId="guest-upcoming" />
          </section>
          <section id="historial" className={styles.section}>
            <h2 className="flex items-center gap-2 border-b border-stone-200 px-5 py-3 text-sm font-semibold">
              Historial <Badge>{past.length}</Badge>
            </h2>
            <StayTable stays={past} testId="guest-history" />
          </section>
        </div>
        <aside className={`${styles.surface} ${styles.rail}`} aria-label="Origen del huésped">
          <section>
            <h2>Origen del registro</h2>
            <p>{g.source ? SOURCE_LABELS[g.source] : "Creado con su primera reserva"}</p>
            {g.sourceReference ? (
              <p className="mt-2 text-sm">Referencia {g.sourceReference}</p>
            ) : null}
            <p className="mt-4 text-sm text-stone-600">
              Las estadías se consultan en el contexto de este hotel. Compartir nombre o contacto no
              combina personas.
            </p>
          </section>
        </aside>
      </div>
      <Link href="/huespedes" className={buttonClass("ghost")}>
        Buscar huéspedes
      </Link>
    </div>
  );
}
