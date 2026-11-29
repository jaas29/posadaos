# Direct booking

The owner can publish `/reservar/<property-slug>` in Spanish or append `?lang=en` for English. It starts closed. Enable it only when PosadaOS controls inventory and the team can coordinate all other sales channels. Cloudbeds companion mode closes the page.

## Set up as owner

1. Configure an active CRC rate plan under **Tarifas**. Review nightly prices, occupancy, taxes, fees and restrictions.
2. In **Configuración → Reservas directas**, select the rate plan and sellable room types. Review the room descriptions, booking limits and policies in both languages, including the privacy notice. The guest pays on arrival.
3. Choose **Pendiente de confirmación por recepción** or **Confirmada**. Either option reserves inventory when the guest submits. Confirm inventory authority, enable the page and make a fictional booking in staging.
4. Copy the link or button from settings. Disable the page in settings to stop new bookings. Existing reservations remain available to staff.

Guests see a nightly price breakdown and accept the total. The submission rechecks price and capacity in the ordinary reservation transaction. Reception can confirm requests from the stay detail and find requests in **Hoy**. A configured email channel queues an acknowledgment or confirmation. If it cannot be queued, the guest still receives an on-screen result and **Hoy** flags the booking for follow-up.

## Hosted configuration

Configure the restricted runtime connection in the [deployment guide](DEPLOY.md#worker-and-authenticated-callbacks). Optionally set `POSADA_PUBLIC_BOOKING_ORIGIN` to the HTTPS origin for shareable links. On Netlify the application uses the platform's verified client IP header. Behind another proxy, set `POSADA_DIRECT_BOOKING_IP_HEADER` only to a header the proxy overwrites with the verified client IP.

The form has rate limits, expiring quotes and a honeypot. Turnstile is optional. To enable it, set both `POSADA_DIRECT_BOOKING_TURNSTILE_SITE_KEY` and `POSADA_DIRECT_BOOKING_TURNSTILE_SECRET`. Optionally pin the expected hostname with `POSADA_DIRECT_BOOKING_TURNSTILE_HOSTNAME`.
