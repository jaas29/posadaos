// Property module public interface: room types and physical rooms for a property.
import type { AppSupabaseClient } from "@/platform/supabase/types";

export interface RoomTypeWithRooms {
  id: string;
  code: string;
  name: string;
  maxOccupancy: number;
  rooms: { id: string; code: string; name: string }[];
}

export async function listRoomTypes(
  client: AppSupabaseClient,
  propertyId: string,
): Promise<RoomTypeWithRooms[]> {
  const { data, error } = await client
    .from("room_types")
    .select("id, code, name, max_occupancy, sort_order, rooms(id, code, name, sort_order, active)")
    .eq("property_id", propertyId)
    .eq("active", true)
    .order("sort_order");
  if (error) throw new Error(`No se pudieron cargar los tipos de habitación: ${error.message}`);

  return (data ?? []).map((type) => ({
    id: type.id,
    code: type.code,
    name: type.name,
    maxOccupancy: type.max_occupancy,
    rooms: type.rooms
      .filter((room) => room.active)
      .sort((a, b) => a.sort_order - b.sort_order)
      .map(({ id, code, name }) => ({ id, code, name })),
  }));
}

export * from "./config";
