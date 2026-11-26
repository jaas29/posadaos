import { PageHeader, DataTableFrame } from "@/ui/workspace";
import styles from "../reservas/_components/records.module.css";
import type { Metadata } from "next";
import Link from "next/link";
import { authorize } from "@/modules/access";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { Input } from "@/ui/field";
import { requireGuestStaff } from "./_lib/services";

export const metadata: Metadata = { title: "Huéspedes" };

export default async function GuestsPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string }>;
}) {
  const { actor, guests } = await requireGuestStaff();
  const query = ((await searchParams).q ?? "").trim().slice(0, 200);
  const result = query ? await guests.searchGuests({ query, limit: 50 }) : null;

  return (
    <div className={`${styles.workspace} ${styles.directory} space-y-6`}>
      <PageHeader
        title="Huéspedes"
        eyebrow={actor.property.name}
        description="Encuentre una persona y consulte sus estadías."
        actions={
          <>
            {" "}
            {authorize(actor, "reservations.manage") ? (
              <Link href="/huespedes/nuevo" className={buttonClass("primary")}>
                Nuevo huésped
              </Link>
            ) : null}
          </>
        }
      />

      <form
        method="get"
        role="search"
        aria-label="Buscar huéspedes"
        className="flex flex-wrap items-end gap-3 rounded-lg border border-stone-200 bg-white p-4"
      >
        <label className="text-sm">
          <span className="block text-xs text-stone-600">
            Nombre, correo, teléfono o código de reserva
          </span>
          <Input name="q" defaultValue={query} className="w-full sm:w-80" minLength={2} />
        </label>
        <button type="submit" className={buttonClass("secondary")}>
          Buscar
        </button>
      </form>

      {!result ? (
        <p className="text-sm text-stone-600">Escriba al menos 2 caracteres para buscar.</p>
      ) : result.status !== "ok" ? (
        <Alert tone="error" title="No se pudo buscar">
          {result.message}
        </Alert>
      ) : result.data.guests.length === 0 ? (
        <p className="rounded-lg border border-stone-200 bg-white px-4 py-6 text-center text-sm text-stone-600">
          No se encontraron huéspedes con «{query}».
        </p>
      ) : (
        <div data-testid="guest-results">
          <div className="sm:hidden">
            <p className="border-y border-stone-200 py-3 text-xs text-stone-600">
              {result.data.guests.length} huésped(es) mostrado(s)
            </p>
            <ul className="divide-y divide-stone-200">
              {result.data.guests.map((g) => (
                <li key={g.id} className="space-y-2 py-4">
                  <Link
                    href={`/huespedes/${g.id}`}
                    className="font-semibold text-brand-700 underline"
                  >
                    {g.fullName}
                  </Link>
                  <p className="text-sm">{g.email ?? "Sin correo"}</p>
                  <p className="text-sm">{g.phone ?? "Sin teléfono"}</p>
                  <p className="text-xs text-stone-600">ID {g.id.slice(0, 8)}</p>
                </li>
              ))}
            </ul>
          </div>
          <DataTableFrame
            className="hidden sm:block"
            caption={`Huéspedes: ${result.data.guests.length} resultado(s)`}
          >
            <thead className="text-left text-xs text-stone-500">
              <tr>
                <th className="px-4 py-2 font-medium">Nombre</th>
                <th className="px-4 py-2 font-medium">Correo</th>
                <th className="px-4 py-2 font-medium">Teléfono</th>
                <th className="px-4 py-2 font-medium">Registro</th>
              </tr>
            </thead>
            <tbody>
              {result.data.guests.map((g) => (
                <tr key={g.id} className="border-t border-stone-100" data-guest-id={g.id}>
                  <td className="px-4 py-2">
                    <Link
                      href={`/huespedes/${g.id}`}
                      className="font-medium text-brand-700 underline"
                    >
                      {g.fullName}
                    </Link>
                  </td>
                  <td className="px-4 py-2">{g.email ?? "—"}</td>
                  <td className="px-4 py-2">{g.phone ?? "—"}</td>
                  <td className="px-4 py-2 text-xs text-stone-500">
                    {/* Short stable ID tells apart people who share a name. */}
                    ID {g.id.slice(0, 8)}
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTableFrame>
          {result.data.hasMore ? (
            <p className="border-t border-stone-200 px-4 py-2 text-xs text-stone-600">
              Hay más resultados; refine la búsqueda.
            </p>
          ) : null}
        </div>
      )}
      <p className="text-xs text-stone-500">
        Personas con el mismo nombre o correo se muestran por separado; no se combinan
        automáticamente.
      </p>
    </div>
  );
}
