import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { addDays, localToday } from "@/contracts/dates";
import { bookingClientIp, turnstileSettings } from "@/modules/direct-booking/abuse";
import {
  getLanguage,
  idSchema,
  parseSearch,
  slugSchema,
  type BookingOption,
} from "@/modules/direct-booking/contracts";
import {
  allowBookingRequest,
  bookingError,
  findBookingOptions,
  readBookingOffer,
  readBookingPage,
} from "@/modules/direct-booking/server";
import { Alert } from "@/ui/alert";
import { Button, buttonClass } from "@/ui/button";
import { Field, Input } from "@/ui/field";
import { book } from "./actions";
import { bookingCopy, bookingErrors } from "./copy";
import { GuestForm } from "./guest-form";
import {
  bookingUrl,
  formatBookingDate,
  GuestShell,
  Policies,
  PriceBreakdown,
} from "./presentation";
import styles from "./booking.module.css";

export const dynamic = "force-dynamic";
type Query = Record<string, string | string[] | undefined>;
type Props = { params: Promise<{ slug: string }>; searchParams: Promise<Query> };
const searchFields = ["arrival", "departure", "rooms", "adults", "children"] as const;

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  const language = getLanguage((await searchParams).lang);
  return {
    title: bookingCopy[language].book,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function BookingRoute({ params, searchParams }: Props) {
  const [{ slug }, query] = await Promise.all([params, searchParams]);
  if (!slugSchema.safeParse(slug).success) notFound();
  const language = getLanguage(query.lang);
  const text = bookingCopy[language];
  const errors = bookingErrors[language];
  let property;
  try {
    property = await readBookingPage(slug);
  } catch (error) {
    return (
      <GuestShell slug={slug} language={language} title={text.book}>
        <Alert tone="error">{errors[bookingError(error)]}</Alert>
      </GuestShell>
    );
  }
  if (!property) notFound();

  const today = localToday(property.timezone);
  const values = new URLSearchParams();
  for (const key of searchFields) {
    const value = query[key];
    if (typeof value === "string" && value.length <= 10) values.set(key, value);
  }
  const selected = idSchema.safeParse(query.offer);
  const type = idSchema.safeParse(query.roomType);
  if (query.offer !== undefined || query.roomType !== undefined) {
    let offer;
    let message: string = errors.stale;
    if (selected.success && type.success) {
      try {
        offer = await readBookingOffer(slug, selected.data, type.data);
      } catch (error) {
        message = errors[bookingError(error)];
      }
    }
    if (!offer || !selected.success || !type.success) {
      return (
        <GuestShell slug={slug} language={language} property={property} title={text.book}>
          <Alert tone="error">{message}</Alert>
          <Link
            className={buttonClass("secondary", "mt-4")}
            href={bookingUrl(slug, language, values)}
            prefetch={false}
          >
            {text.back}
          </Link>
        </GuestShell>
      );
    }
    const completeValues = new URLSearchParams(values);
    completeValues.set("offer", selected.data);
    completeValues.set("roomType", type.data);
    const confirmed = property.status === "confirmed";
    return (
      <GuestShell
        slug={slug}
        language={language}
        property={property}
        switchValues={completeValues}
        title={text.book}
      >
        <Link
          className={buttonClass("secondary", "mb-4")}
          href={bookingUrl(slug, language, values)}
          prefetch={false}
        >
          {text.back}
        </Link>
        <div className={styles.columns}>
          <section className={styles.panel}>
            <h2>{text.guest}</h2>
            {confirmed ? null : <p className="mt-2 text-sm text-stone-600">{text.pending}</p>}
            <GuestForm
              action={book.bind(null, slug, selected.data, type.data, language)}
              language={language}
              privacy={property.policies[language].privacy}
              siteKey={turnstileSettings()?.siteKey}
              confirmed={confirmed}
            />
          </section>
          <div className="space-y-4">
            <section className={styles.panel}>
              <h2>{offer.option.name}</h2>
              <p className="mt-2 text-sm">
                {formatBookingDate(offer.arrival, language)} –{" "}
                {formatBookingDate(offer.departure, language)}
              </p>
              <p className="mb-4 mt-1 text-sm">
                {text.rooms} {offer.rooms} · {text.adults} {offer.adults} · {text.children}{" "}
                {offer.children}
              </p>
              <PriceBreakdown option={offer.option} rooms={offer.rooms} language={language} />
            </section>
            <Policies property={property} language={language} />
          </div>
        </div>
      </GuestShell>
    );
  }

  const searching = searchFields.some((key) => query[key] !== undefined);
  const input = parseSearch(Object.fromEntries(values), property, today);
  let options: { id?: string | null; options: BookingOption[] } | null = null;
  let error: string | null = null;
  if (searching) {
    if (!input) error = errors.invalid;
    else {
      try {
        const ip = bookingClientIp(await headers());
        if (await allowBookingRequest(slug, "search", ip))
          options = await findBookingOptions(slug, input);
        else error = errors.limited;
      } catch (cause) {
        error = errors[bookingError(cause)];
      }
    }
  }
  const offerId = options?.id;
  return (
    <GuestShell
      slug={slug}
      language={language}
      property={property}
      switchValues={values}
      title={text.book}
    >
      <div className={styles.columns}>
        <div className="space-y-4">
          <section className={styles.panel}>
            <h2>{text.dates}</h2>
            <form method="get" className={`mt-4 ${styles.search}`}>
              <input type="hidden" name="lang" value={language} />
              <Field htmlFor="arrival" label={text.arrival}>
                <Input
                  id="arrival"
                  type="date"
                  name="arrival"
                  required
                  min={today}
                  max={addDays(today, 730)}
                  defaultValue={values.get("arrival") ?? today}
                />
              </Field>
              <Field htmlFor="departure" label={text.departure}>
                <Input
                  id="departure"
                  type="date"
                  name="departure"
                  required
                  min={addDays(today, 1)}
                  defaultValue={values.get("departure") ?? addDays(today, 1)}
                />
              </Field>
              <Field htmlFor="adults" label={text.adults}>
                <Input
                  id="adults"
                  type="number"
                  name="adults"
                  required
                  min="1"
                  max="12"
                  defaultValue={values.get("adults") ?? "2"}
                />
              </Field>
              <Field htmlFor="children" label={text.children}>
                <Input
                  id="children"
                  type="number"
                  name="children"
                  required
                  min="0"
                  max="12"
                  defaultValue={values.get("children") ?? "0"}
                />
              </Field>
              <Field htmlFor="rooms" label={text.rooms}>
                <Input
                  id="rooms"
                  type="number"
                  name="rooms"
                  required
                  min="1"
                  max={property.max_rooms}
                  defaultValue={values.get("rooms") ?? "1"}
                />
              </Field>
              <div className={styles.searchActions}>
                {property.max_rooms > 1 ? (
                  <p className="mb-2 text-sm text-stone-600">{text.sameRooms}</p>
                ) : null}
                <Button type="submit">{text.search}</Button>
              </div>
            </form>
          </section>
          {error ? <Alert tone="error">{error}</Alert> : null}
          {options ? (
            <section className="space-y-3" aria-labelledby="room-options">
              <h2 id="room-options" className="text-xl font-semibold">
                {text.options}
              </h2>
              {options.options.length === 0 ? <p className={styles.panel}>{text.empty}</p> : null}
              {offerId &&
                options.options.map((option) => {
                  const choice = new URLSearchParams(values);
                  choice.set("offer", offerId);
                  choice.set("roomType", option.id);
                  return (
                    <article className={`${styles.panel} ${styles.room}`} key={option.id}>
                      {option.info.photo ? (
                        // Owner-configured HTTPS media is loaded directly. The server never fetches it.
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={option.info.photo}
                          alt=""
                          className={styles.photo}
                          loading="lazy"
                          referrerPolicy="no-referrer"
                        />
                      ) : (
                        <div className={styles.placeholder}>{text.photo}</div>
                      )}
                      <div className="space-y-3">
                        <h3 className="text-lg font-semibold">{option.name}</h3>
                        {option.info[language] ? (
                          <p className="text-sm text-stone-600">{option.info[language]}</p>
                        ) : null}
                        <PriceBreakdown
                          option={option}
                          rooms={input?.rooms ?? 1}
                          language={language}
                        />
                        <Link
                          aria-label={`${text.choose} · ${option.name}`}
                          href={bookingUrl(slug, language, choice)}
                          prefetch={false}
                          className={buttonClass("secondary")}
                        >
                          {text.choose}
                        </Link>
                      </div>
                    </article>
                  );
                })}
            </section>
          ) : null}
        </div>
        <Policies property={property} language={language} />
      </div>
    </GuestShell>
  );
}
