import "server-only";
import type { Actor } from "@/contracts/access";
import { listRoomTypes, type RoomTypeWithRooms } from "@/modules/property";
import { createUserClient } from "@/platform/supabase/server";

/** Active room types and rooms of the actor's property, or null when they cannot load. */
export async function loadRoomTypes(actor: Actor): Promise<RoomTypeWithRooms[] | null> {
  try {
    return await listRoomTypes(await createUserClient(), actor.property.id);
  } catch {
    return null;
  }
}
