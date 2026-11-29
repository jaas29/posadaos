// Fictional values in the shape of the documented Reservation: Book sample.
export const AIOSELL_TEST_ENV = {
  POSADA_AIOSELL_MODE: "sandbox",
  POSADA_AIOSELL_HOTEL_CODE: "sandbox-pms",
  POSADA_AIOSELL_BASIC_AUTH: "fake-api:local-only",
  POSADA_AIOSELL_WEBHOOK_SECRET: "fake-webhook:fictional-callback-only-94a6d65ab341e",
  POSADA_AIOSELL_BASE_URL: "https://live.aiosell.com/api/v2/cm",
};

export function aiosellFixture(
  action: "book" | "modify",
  bookingId: string,
  checkin: string,
  checkout: string,
) {
  return {
    action,
    hotelCode: "SANDBOX-PMS",
    channel: "Booking.com",
    bookingId,
    cmBookingId: "ITINERARIO-FICTICIO",
    bookedOn: "2022-12-08 15:25:35",
    checkin,
    checkout,
    segment: "OTA",
    specialRequests: "Solicitud ficticia",
    pah: false,
    amount: { amountAfterTax: 1204, amountBeforeTax: 1075, tax: 129, currency: "INR" },
    guest: { firstName: "Invitada", lastName: "Ficticia", email: "fictional@example.test" },
    rooms: [
      {
        roomCode: "suite",
        rateplanCode: "suite-d-cp",
        guestName: "Invitada Ficticia",
        occupancy: { adults: 2, children: 0 },
        prices: [{ date: checkin, sellRate: 537.5 }],
      },
    ],
    creditCard: { cardNumber: "FICTIONAL-SENTINEL", cvv: "FICTIONAL-SENTINEL" },
  };
}

export function aiosellCancel(bookingId: string) {
  return { action: "cancel", hotelCode: "sandbox-pms", channel: "booking.com", bookingId };
}
