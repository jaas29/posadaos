// pnpm cloudbeds:fake — a fake Cloudbeds on this computer for demos, with fictional bookings
// for today. It is not Cloudbeds. To make a new booking appear while presenting:
//   curl http://127.0.0.1:3198
import { createServer } from "node:http";
import { addDays, localToday } from "@/contracts/dates";
import { fakeReservation, startFakeCloudbeds } from "../tests/fixtures/cloudbeds-fake";

const today = localToday("America/Costa_Rica");
const day = (offset: number) => addDays(today, offset);

async function main() {
  const fake = await startFakeCloudbeds(
    [
      fakeReservation({
        reservationID: "CB-1001",
        guestName: "Marta Demo Ulate",
        startDate: day(-2),
        endDate: today,
        status: "checked_in",
        roomName: "102",
        balance: 45,
      }),
      fakeReservation({
        reservationID: "CB-1002",
        guestName: "Felipe Ficticio Soto",
        startDate: day(-1),
        endDate: today,
        status: "checked_in",
        roomName: "Ejemplo 201",
        roomTypeName: "Superior",
      }),
      fakeReservation({
        reservationID: "CB-1003",
        guestName: "Carmen Prueba Alfaro",
        startDate: today,
        endDate: day(3),
        roomName: "103",
        sourceName: "Expedia",
      }),
      fakeReservation({
        reservationID: "CB-1004",
        guestName: "Gabriel Demo Arce",
        startDate: today,
        endDate: day(1),
        roomName: null,
        roomTypeName: "Suite Vista al Volcán",
        balance: 120,
      }),
      fakeReservation({
        reservationID: "CB-1005",
        guestName: "Natalia Ejemplo Segura",
        startDate: day(3),
        endDate: day(6),
        roomName: "102",
      }),
      fakeReservation({
        reservationID: "CB-1006",
        guestName: "Pedro Prueba Mora",
        startDate: today,
        endDate: day(2),
        status: "canceled",
        roomName: "103",
      }),
    ],
    3199,
  );
  const control = createServer((req, res) => {
    fake.reservations.push(
      fakeReservation({
        reservationID: `CB-${2000 + fake.reservations.length}`,
        guestName: "Valeria Ejemplo Brenes",
        startDate: today,
        endDate: day(2),
        roomName: null,
        roomTypeName: "Cabina Familiar",
        sourceName: "Booking.com",
      }),
    );
    res.end("Nueva reserva ficticia creada. Presione Sincronizar en PosadaOS.\n");
    void req;
  });
  control.listen(3198, "127.0.0.1");
  console.log(`Cloudbeds de prueba listo: ${fake.url}`);
  console.log("Nueva reserva durante la demo: curl http://127.0.0.1:3198");
}

void main();
