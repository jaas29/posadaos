import { expect, test } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { addDays, localToday } from "../../src/contracts/dates";
import { createMessagingService } from "../../src/modules/messaging";
import { createGuestService } from "../../src/modules/reservations";
import { newKey, signedIn, stay, TYPES, USERS } from "../integration/helpers";

// Fictional records through public modules; no provider or send is configured.
test("reservation, calendar and message quick views trap/restore focus, dismiss with Escape and retain full-page links", async ({
  page,
}) => {
  const session = await signedIn(USERS.reception);
  const arrival = addDays(localToday("America/Costa_Rica"), 145);
  const created = await session.service.createReservation({
    source: "phone",
    guest: { fullName: "Panel Ficticio" },
    items: [stay(TYPES.standard, arrival, addDays(arrival, 1))],
    idempotencyKey: newKey("panel"),
  });
  if (created.status !== "ok") throw Error(JSON.stringify(created));
  const reservation = await session.service.getReservation(created.data.reservationId);
  if (reservation.status !== "ok") throw Error(JSON.stringify(reservation));
  const messaging = createMessagingService(session.client, session.actor, {
    guests: createGuestService(session.client, session.actor),
  });
  const thread = await messaging.createThread({
    channel: "email",
    guestId: reservation.data.guest.id,
    reservationId: reservation.data.id,
    subject: "Panel ficticio",
    idempotencyKey: newKey("panel-thread"),
  });
  if (thread.status !== "ok") throw Error(JSON.stringify(thread));
  await page.goto("/ingresar");
  await page.getByLabel("Correo electrónico").fill(USERS.reception);
  await page.getByLabel("Contraseña").fill("Demo-Posada-2026");
  await page.getByRole("button", { name: "Ingresar" }).click();
  await expect(page).toHaveURL(/\/hoy/);
  for (const path of [
    `/reservas?q=${created.data.code}`,
    `/calendario?desde=${arrival}`,
    "/mensajes",
  ]) {
    await page.goto(path);
    const trigger = page.getByRole("button", { name: /Vista rápida/ }).first();
    await expect(trigger).toBeEnabled();
    await trigger.focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate((element) => element.matches(":modal"))).toBe(true);
    // Programmatic focus cannot leave a native modal for the inert page navigation.
    await page
      .getByRole("navigation", { name: "Principal", exact: true })
      .locator("a")
      .first()
      .evaluate((element) => (element as HTMLElement).focus());
    expect(await dialog.evaluate((element) => element.contains(document.activeElement))).toBe(true);
    await expect(dialog.getByRole("button", { name: "Cerrar", exact: true })).toBeFocused();
    const link = dialog.getByRole("link", { name: "Abrir detalle completo" });
    await expect(link).toHaveAttribute(
      "href",
      path === "/mensajes"
        ? `/mensajes/${thread.data.threadId}`
        : `/reservas/${reservation.data.id}`,
    );
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(result.violations).toEqual([]);
    // Native dialog makes the background inert and cycles focus within itself.
    await page.keyboard.press("Shift+Tab");
    await expect(link).toBeFocused();
    await link.focus();
    await page.keyboard.press("Tab");
    await expect(dialog.getByRole("button", { name: "Cerrar", exact: true })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
    await trigger.click();
    await dialog.getByRole("link", { name: "Abrir detalle completo" }).click();
    await expect(page).toHaveURL(
      new RegExp(
        path === "/mensajes"
          ? `/mensajes/${thread.data.threadId}`
          : `/reservas/${reservation.data.id}`,
      ),
    );
  }
});
