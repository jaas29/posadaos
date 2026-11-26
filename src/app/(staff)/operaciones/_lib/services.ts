import "server-only";
import { createOperationsService } from "@/modules/operations";
import { listRoomTypes } from "@/modules/property";
import { createUserClient } from "@/platform/supabase/server";
import { requireStaff } from "../../staff-context";

/** Operations service for the signed-in staff member, using the reservation public interface. */
export async function requireOperationsStaff() {
  const context = await requireStaff();
  const client = await createUserClient();
  return {
    ...context,
    client,
    operations: createOperationsService(client, context.actor, context.reservations),
    loadRooms: async () => {
      try {
        const types = await listRoomTypes(client, context.actor.property.id);
        return types.flatMap((t) =>
          t.rooms.map((r) => ({ ...r, roomTypeId: t.id, roomTypeName: t.name })),
        );
      } catch {
        return null;
      }
    },
  };
}

export type RoomOption = {
  id: string;
  code: string;
  name: string;
  roomTypeId: string;
  roomTypeName: string;
};
