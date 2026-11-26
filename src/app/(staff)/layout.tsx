import Link from "next/link";
import { ROLE_LABELS } from "@/contracts/access";
import { readInventorySource, createCloudbedsService } from "@/modules/cloudbeds";
import { SourceNotice } from "@/ui/source-notice";
import { Alert } from "@/ui/alert";
import { Button, buttonClass } from "@/ui/button";
import { signOut } from "../ingresar/actions";
import { listMyProperties } from "@/modules/property";
import { createUserClient } from "@/platform/supabase/server";
import { switchPropertyAction } from "./configuracion/_lib/actions";
import { Brand, StaffTopbar } from "./sidebar";
import { SidebarNav, type NavGroup } from "./sidebar";
import { getStaffContext } from "./staff-context";

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const context = await getStaffContext();

  if (context.status !== "ok") {
    return (
      <main id="contenido" tabIndex={-1} className="mx-auto max-w-lg space-y-4 px-4 py-16">
        <Alert tone="error" title="Acceso no disponible">
          {context.message}
        </Alert>
        <form action={signOut}>
          <Button type="submit" variant="secondary">
            Salir
          </Button>
        </form>
      </main>
    );
  }

  const { actor } = context;
  const client = await createUserClient();
  const source = await readInventorySource(client, actor.property.id);
  const mirrorStatus =
    source.status === "ok" && source.data.mode === "cloudbeds"
      ? await createCloudbedsService(client, actor).getSyncStatus()
      : null;
  const properties = await listMyProperties(await createUserClient());
  const canConfigure = (
    ["property.configure", "memberships.manage", "integrations.manage"] as const
  ).some((p) => actor.permissions.has(p));
  const can = (permission: Parameters<typeof actor.permissions.has>[0]) =>
    actor.permissions.has(permission);
  const groups: NavGroup[] = [
    {
      label: "Recepción",
      items: [
        { href: "/hoy", label: "Hoy", icon: "hoy" },
        { href: "/calendario", label: "Calendario", icon: "calendario" },
        { href: "/reservas", label: "Reservas", icon: "reservas" },
        { href: "/huespedes", label: "Huéspedes", icon: "huespedes" },
        { href: "/operaciones", label: "Limpieza", icon: "operaciones" },
      ],
    },
    {
      label: "Dinero",
      items: [
        { href: "/folios", label: "Cobros y saldos", icon: "folios" },
        { href: "/tarifas", label: "Tarifas", icon: "tarifas" },
        ...(can("reports.owner")
          ? [{ href: "/reportes", label: "Reportes", icon: "reportes" } as const]
          : []),
      ],
    },
    {
      label: "Comunicación",
      items: [
        { href: "/mensajes", label: "Mensajes", icon: "mensajes" },
        { href: "/asistente", label: "Asistente", icon: "asistente" },
        ...(can("integrations.manage")
          ? [{ href: "/canales", label: "Canales", icon: "canales" } as const]
          : []),
      ],
    },
    {
      label: "Hotel",
      items: [
        { href: "/experiencias", label: "Experiencias", icon: "experiencias" },
        ...(can("migration.execute")
          ? [{ href: "/importar", label: "Datos de Cloudbeds", icon: "importar" } as const]
          : []),
        ...(canConfigure
          ? [{ href: "/configuracion", label: "Configuración", icon: "configuracion" } as const]
          : []),
      ],
    },
  ];
  const navigation: NavGroup[] = [
    {
      label: "Recepción",
      items: groups
        .flatMap((g) => g.items)
        .filter((i) =>
          ["/hoy", "/calendario", "/reservas", "/huespedes", "/operaciones", "/mensajes"].includes(
            i.href,
          ),
        ),
    },
    {
      label: "Gestión",
      items: groups
        .flatMap((g) => g.items)
        .filter(
          (i) =>
            ![
              "/hoy",
              "/calendario",
              "/reservas",
              "/huespedes",
              "/operaciones",
              "/mensajes",
            ].includes(i.href),
        ),
    },
  ];

  return (
    <div className="staff-shell">
      <aside className="staff-header" aria-label="Navegación y perfil">
        <Brand />
        <SidebarNav
          groups={navigation}
          identity={
            <>
              <div className="staff-identity">
                <span className="staff-property-icon" aria-hidden="true">
                  ⌂
                </span>
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold" data-testid="property-name">
                    {actor.property.name}
                  </p>
                  <p className="text-xs text-stone-500">
                    {actor.property.isFixture
                      ? "PosadaOS · Datos ficticios"
                      : "PosadaOS · Gestión del hotel"}
                  </p>
                </div>
              </div>
            </>
          }
          profile={
            <>
              <div className="staff-profile">
                {source.status === "ok" &&
                source.data.mode === "posadaos" &&
                can("reservations.manage") ? (
                  <Link href="/reservas/nueva" className={buttonClass("secondary")}>
                    Nueva reserva
                  </Link>
                ) : null}
                <div className="min-w-0 text-xs">
                  <p className="max-w-40 truncate font-semibold">{actor.displayName}</p>
                  <p className="text-stone-500" data-testid="staff-role">
                    {ROLE_LABELS[actor.role]}
                  </p>
                </div>
                <form action={signOut}>
                  <Button type="submit" variant="ghost">
                    Salir
                  </Button>
                </form>
              </div>
            </>
          }
        />
      </aside>
      <div className="staff-workspace">
        <StaffTopbar groups={navigation} />
        {properties.length > 1 ? (
          <div className="staff-property-switch">
            <form
              action={switchPropertyAction}
              className="flex max-w-lg flex-wrap items-center gap-2"
            >
              <label htmlFor="cambiar-propiedad" className="text-xs text-stone-600">
                Propiedad activa
              </label>
              <select
                id="cambiar-propiedad"
                name="propertyId"
                defaultValue={actor.property.id}
                className="min-h-11 min-w-0 flex-1 rounded-control border border-stone-300 bg-white px-2 text-sm"
              >
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
              <Button type="submit" variant="secondary">
                Cambiar
              </Button>
            </form>
          </div>
        ) : null}
        <aside aria-label="Contexto de inventario">
          {source.status !== "ok" ? (
            <SourceNotice
              source={{ kind: "unknown", label: "Fuente de inventario desconocida" }}
              coverage="unavailable"
              description={source.message}
            />
          ) : source.data.mode === "cloudbeds" ? (
            <SourceNotice
              source={{
                kind: "mirror",
                label: "Inventario de Cloudbeds · Copia API",
                asOfLabel: "Última lectura correcta",
                asOf:
                  mirrorStatus?.status === "ok" && mirrorStatus.data?.ok
                    ? mirrorStatus.data.finishedAt
                    : null,
              }}
              coverage={mirrorStatus?.status === "ok" ? "unknown" : "unavailable"}
              description="Esta copia no permite vender habitaciones."
            />
          ) : (
            <SourceNotice
              source={{ kind: "local", label: "Inventario de PosadaOS" }}
              description="Operación independiente"
            />
          )}
        </aside>
        <main id="contenido" tabIndex={-1} className="staff-main">
          {children}
        </main>
      </div>
    </div>
  );
}
