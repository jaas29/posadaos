import type { ReactNode } from "react";
import type { Route } from "next";
import Link from "next/link";
import { formatLocalDate } from "@/contracts/dates";
import { minorToDecimal } from "@/modules/rates";
import type {
  BookingLanguage,
  BookingOption,
  BookingPage,
} from "@/modules/direct-booking/contracts";
import { buttonClass } from "@/ui/button";
import { bookingCopy } from "./copy";
import styles from "./booking.module.css";

export function bookingUrl(slug: string, language: BookingLanguage, values?: URLSearchParams) {
  const query = new URLSearchParams(values);
  query.set("lang", language);
  return `/reservar/${slug}?${query}` as Route;
}

export function GuestShell({
  slug,
  language,
  property,
  switchValues,
  title,
  children,
  receipt,
}: {
  slug: string;
  language: BookingLanguage;
  property?: BookingPage;
  switchValues?: URLSearchParams;
  title: string;
  children: ReactNode;
  receipt?: string;
}) {
  const other = language === "es" ? "en" : "es";
  const alternate = receipt
    ? (`/reservar/${slug}/confirmacion/${receipt}?lang=${other}` as Route)
    : bookingUrl(slug, other, switchValues);
  return (
    <main id="contenido" lang={language} className={styles.page}>
      <header className={styles.masthead}>
        {property ? (
          <span className="font-semibold text-brand-900">{property.name}</span>
        ) : (
          <span />
        )}
        <Link
          href={alternate}
          prefetch={false}
          hrefLang={other}
          lang={other}
          className={buttonClass("ghost")}
        >
          {other === "en" ? "English" : "Español"}
        </Link>
      </header>
      <div className={styles.heading}>
        <h1>{title}</h1>
        {property?.fixture ? (
          <p className="mt-3 text-sm text-stone-600">{bookingCopy[language].fixture}</p>
        ) : null}
      </div>
      {children}
    </main>
  );
}

export function formatBookingDate(
  date: BookingOption["quote"]["nightly"][number]["date"],
  language: BookingLanguage,
) {
  return formatLocalDate(
    date,
    new Intl.DateTimeFormat(bookingCopy[language].locale, { dateStyle: "medium", timeZone: "UTC" }),
  );
}

export function PriceBreakdown({
  option,
  rooms,
  language,
}: {
  option: BookingOption;
  rooms: number;
  language: BookingLanguage;
}) {
  const { quote } = option;
  const text = bookingCopy[language];
  const formatter = new Intl.NumberFormat(text.locale, {
    style: "currency",
    currency: quote.currency,
  });
  const money = (minor: bigint) =>
    formatter.format(
      minorToDecimal((minor * BigInt(rooms)).toString(), quote.currency) as unknown as number,
    );
  const nightly = quote.nightly.reduce((sum, line) => sum + BigInt(line.total_minor), 0n);
  const total = BigInt(quote.total_minor);
  return (
    <div className="space-y-2 text-sm">
      <h3 className="font-semibold">
        {text.nightly} · {quote.currency}
      </h3>
      <dl className="space-y-1">
        {quote.nightly.map((line) => (
          <div className="flex justify-between gap-3" key={line.date}>
            <dt>{formatBookingDate(line.date, language)}</dt>
            <dd>{money(BigInt(line.total_minor))}</dd>
          </div>
        ))}
        {total > nightly ? (
          <div className="flex justify-between gap-3">
            <dt>{text.stayCharge}</dt>
            <dd>{money(total - nightly)}</dd>
          </div>
        ) : null}
        <div className="mt-2 flex justify-between gap-3 border-t border-stone-200 pt-2 text-base font-bold text-brand-900">
          <dt>{text.total}</dt>
          <dd>{money(total)}</dd>
        </div>
      </dl>
    </div>
  );
}

export function Policies({
  property,
  language,
}: {
  property: BookingPage;
  language: BookingLanguage;
}) {
  const text = bookingCopy[language];
  return (
    <section className={styles.panel}>
      <h2>{text.policies}</h2>
      <dl className="mt-4 space-y-4">
        {(["checkin", "cancellation", "deposit"] as const).map((key) => (
          <div key={key}>
            <dt className="font-semibold">{text[key]}</dt>
            <dd className="mt-1 whitespace-pre-line text-stone-600">
              {property.policies[language][key]}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
