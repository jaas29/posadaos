import type { Metadata } from "next";
import { Alert } from "@/ui/alert";
import { DataTableFrame, RoomMarker, StateLabel } from "@/ui/workspace";
import { RoomForm, RoomTypeForm } from "../_lib/forms";
import { requireConfigPage } from "../_lib/services";
import { ConfigShell, Section, EditSection } from "../_lib/shell";

export const metadata: Metadata = { title: "Habitaciones · Configuración" };

export default async function RoomsConfigPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const { config, allowed, actor } = await requireConfigPage("property.configure");
  const { resultado } = await searchParams;
  const types = allowed ? await config.listRoomTypes() : [];
  return (
    <ConfigShell
      current="/configuracion/habitaciones"
      title={`Habitaciones · ${actor.property.name}`}
      description="El tipo define la ocupación máxima y la tarifa; cada habitación física pertenece a un tipo. Desactivar una habitación con reservas futuras asignadas se rechaza."
      resultado={resultado}
      allowed={allowed}
      deniedMessage="Solo un propietario/a puede configurar habitaciones."
    >
      {!types ? (
        <Alert tone="error">No se pudieron cargar las habitaciones. Recargue la página.</Alert>
      ) : (
        <>
          <p className="mb-6 text-sm text-stone-600">
            Inventario guardado de esta propiedad
            {actor.property.isFixture ? " · datos ficticios" : ""}. Use la lista física confirmada:
            no se generan números ni habitaciones automáticamente. Esta lista no reconstruye el
            inventario histórico.
          </p>
          {types.length === 0 ? (
            <Alert>
              Esta propiedad todavía no tiene tipos de habitación. Agregue el primero abajo.
            </Alert>
          ) : null}
          {types.map((type) => (
            <Section key={type.id} title={`${type.code} · ${type.name}`}>
              <div className="flex flex-wrap items-center gap-4 text-sm">
                <StateLabel tone={type.active ? "positive" : "neutral"}>
                  {type.active ? "Tipo activo" : "Tipo inactivo"}
                </StateLabel>
                <span>Ocupación máxima: {type.maxOccupancy}</span>
                <span>{type.rooms.filter((r) => r.active).length} habitaciones activas</span>
              </div>
              <EditSection label={`Editar tipo ${type.code}`}>
                <RoomTypeForm type={type} />
              </EditSection>
              <DataTableFrame
                caption={`Habitaciones registradas · ${type.code}`}
                state={
                  type.rooms.length === 0 ? (
                    <p className="text-sm">No hay habitaciones registradas para este tipo.</p>
                  ) : undefined
                }
              >
                <thead>
                  <tr>
                    <th scope="col">Código</th>
                    <th scope="col">Nombre</th>
                    <th scope="col">Capacidad del tipo</th>
                    <th scope="col">Estado</th>
                  </tr>
                </thead>
                <tbody>
                  {type.rooms.map((room) => (
                    <tr key={room.id}>
                      <td>
                        <RoomMarker code={room.code} />
                      </td>
                      <td>{room.name}</td>
                      <td>{type.maxOccupancy}</td>
                      <td>
                        <StateLabel tone={room.active ? "positive" : "neutral"}>
                          {room.active ? "Activa" : "Retirada"}
                        </StateLabel>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTableFrame>
              <div className="space-y-3 border-t border-stone-100 pt-3">
                <h4 className="text-sm font-medium">
                  Habitaciones ({type.rooms.filter((r) => r.active).length} activas)
                </h4>
                <ul className="space-y-3" data-testid={`rooms-${type.code}`}>
                  {type.rooms.map((room) => (
                    <li key={room.id}>
                      <EditSection label={`Editar habitación ${room.code}`}>
                        <RoomForm roomTypeId={type.id} typeCode={type.code} room={room} />
                      </EditSection>
                    </li>
                  ))}
                </ul>
                {type.active ? (
                  <div className="border-t border-stone-200 pt-4">
                    <h4 className="mb-4 font-medium">Agregar habitación · {type.code}</h4>
                    <RoomForm roomTypeId={type.id} typeCode={type.code} />
                  </div>
                ) : null}
              </div>
            </Section>
          ))}
          <Section title="Nuevo tipo de habitación">
            <RoomTypeForm />
          </Section>
        </>
      )}
    </ConfigShell>
  );
}
