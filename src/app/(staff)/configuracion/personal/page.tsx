import type { Metadata } from "next";
import { ROLE_LABELS } from "@/contracts/access";
import { Alert } from "@/ui/alert";
import { DataTableFrame, StateLabel } from "@/ui/workspace";
import { ProvisionForm, StaffActiveForm } from "../_lib/forms";
import { requireConfigPage } from "../_lib/services";
import { ConfigShell, Section } from "../_lib/shell";

export const metadata: Metadata = { title: "Personal · Configuración" };

export default async function StaffConfigPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const { config, allowed, actor } = await requireConfigPage("memberships.manage");
  const { resultado } = await searchParams;
  const staff = allowed ? await config.listStaff() : null;
  return (
    <ConfigShell
      current="/configuracion/personal"
      title={`Personal · ${actor.property.name}`}
      description="Dé acceso a recepción u otros propietarios y revóquelo cuando alguien deje de trabajar aquí. La revocación aplica de inmediato, incluso con la sesión abierta."
      resultado={resultado}
      allowed={allowed}
      deniedMessage="Solo un propietario/a puede administrar el acceso del personal."
    >
      {staff && staff.status !== "ok" ? <Alert tone="error">{staff.message}</Alert> : null}
      {staff && staff.status === "ok" ? (
        <>
          <Section title="Accesos de esta propiedad">
            <div data-testid="staff">
              <DataTableFrame caption="Personal con acceso a esta propiedad">
                <thead className="text-left text-xs text-stone-500">
                  <tr>
                    <th scope="col" className="py-2">
                      Nombre
                    </th>
                    <th scope="col" className="py-2">
                      Correo
                    </th>
                    <th scope="col" className="py-2">
                      Rol
                    </th>
                    <th scope="col" className="py-2">
                      Estado
                    </th>
                    <th scope="col" className="py-2">
                      <span className="sr-only">Acciones</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {staff.data.map((m) => (
                    <tr
                      key={m.membershipId}
                      className="border-t border-stone-100"
                      data-testid={`staff-row-${m.email}`}
                    >
                      <td className="py-2 font-medium">{m.displayName}</td>
                      <td className="py-2">{m.email}</td>
                      <td className="py-2">{ROLE_LABELS[m.role]}</td>
                      <td className="py-2">
                        {m.active ? (
                          <StateLabel tone="positive">Activo</StateLabel>
                        ) : (
                          <StateLabel>Revocado</StateLabel>
                        )}
                      </td>
                      <td className="py-2 text-right">
                        {m.userId === actor.userId ? (
                          <span className="text-xs text-stone-500">Usted</span>
                        ) : (
                          <StaffActiveForm
                            membershipId={m.membershipId}
                            name={m.displayName}
                            activate={!m.active}
                          />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTableFrame>
            </div>
          </Section>
          <Section title="Dar acceso">
            <p className="text-sm text-stone-600">
              Revise el correo, el rol y la propiedad antes de dar acceso. Entregue cualquier
              contraseña inicial en privado; no la incluya en capturas ni mensajes compartidos.
            </p>
            <ProvisionForm />
          </Section>
        </>
      ) : null}
    </ConfigShell>
  );
}
