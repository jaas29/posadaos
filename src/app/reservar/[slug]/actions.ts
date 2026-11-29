"use server";

import type { Route } from "next";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { bookingClientIp, verifyTurnstile } from "@/modules/direct-booking/abuse";
import {
  guestSchema,
  idSchema,
  languageSchema,
  slugSchema,
  type BookingLanguage,
} from "@/modules/direct-booking/contracts";
import {
  allowBookingRequest,
  bookingError,
  readBookingPage,
  submitBooking,
  type BookingError,
} from "@/modules/direct-booking/server";

export async function book(
  slug: string,
  offer: string,
  type: string,
  language: BookingLanguage,
  _previous: BookingError | null,
  form: FormData,
): Promise<BookingError | null> {
  if (
    !slugSchema.safeParse(slug).success ||
    !idSchema.safeParse(offer).success ||
    !idSchema.safeParse(type).success ||
    !languageSchema.safeParse(language).success
  )
    return "invalid";
  const ip = bookingClientIp(await headers());
  let receipt: string | undefined;
  let unavailable = false;
  try {
    unavailable = !(await readBookingPage(slug));
    if (!unavailable) {
      if (!(await allowBookingRequest(slug, "submit", ip))) return "limited";
      const guest = guestSchema.safeParse({
        name: form.get("name"),
        email: form.get("email"),
        phone: form.get("phone"),
        country: form.get("country"),
        notes: form.get("notes"),
        privacy: form.get("privacy") === "on",
        marketing: form.get("marketing") === "on",
      });
      if (!guest.success || form.get("address_line2")) return "invalid";
      if (!(await verifyTurnstile(form.get("cf-turnstile-response"), ip, offer)))
        return "challenge";
      receipt = (await submitBooking(slug, offer, type, guest.data, language))?.receipt;
    }
  } catch (error) {
    return bookingError(error);
  }
  if (!receipt) notFound();
  redirect(`/reservar/${slug}/confirmacion/${receipt}?lang=${language}` as Route);
}
