import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLanguage, idSchema, slugSchema } from "@/modules/direct-booking/contracts";
import { bookingError, readBookingPage, readBookingReceipt } from "@/modules/direct-booking/server";
import { Alert } from "@/ui/alert";
import { buttonClass } from "@/ui/button";
import { bookingCopy, bookingErrors, receiptStates } from "../../copy";
import { bookingUrl, GuestShell } from "../../presentation";
import styles from "../../booking.module.css";

export const dynamic = "force-dynamic";
type Props = {
  params: Promise<{ slug: string; receipt: string }>;
  searchParams: Promise<{ lang?: string }>;
};

export async function generateMetadata({ searchParams }: Props): Promise<Metadata> {
  return {
    title: bookingCopy[getLanguage((await searchParams).lang)].updated,
    robots: { index: false, follow: false },
    referrer: "no-referrer",
  };
}

export default async function Confirmation({ params, searchParams }: Props) {
  const [{ slug, receipt }, query] = await Promise.all([params, searchParams]);
  if (!slugSchema.safeParse(slug).success || !idSchema.safeParse(receipt).success) notFound();
  const language = getLanguage(query.lang);
  const text = bookingCopy[language];
  let property;
  let result;
  try {
    [property, result] = await Promise.all([
      readBookingPage(slug),
      readBookingReceipt(slug, receipt),
    ]);
  } catch (cause) {
    return (
      <GuestShell slug={slug} language={language} title={text.updated} receipt={receipt}>
        <Alert tone="error">{bookingErrors[language][bookingError(cause)]}</Alert>
      </GuestShell>
    );
  }
  if (!property || !result) notFound();
  const title =
    result.status === "pending"
      ? text.received
      : result.status === "confirmed"
        ? text.confirmed
        : text.updated;
  return (
    <GuestShell slug={slug} language={language} title={title} property={property} receipt={receipt}>
      <section className={`${styles.panel} max-w-xl`}>
        <h2>{text.code}</h2>
        <p className="my-2 text-3xl font-semibold tabular-nums text-brand-900">{result.code}</p>
        <p>{text.keepCode}</p>
        {result.status === "pending" ? <p className="mt-3">{text.pending}</p> : null}
        {result.status === "pending" || result.status === "confirmed" ? (
          <p className="mt-3 whitespace-pre-line">{property.policies[language].deposit}</p>
        ) : (
          <p className="mt-3">{receiptStates[language][result.status]}</p>
        )}
        <Link className={buttonClass("secondary", "mt-5")} href={bookingUrl(slug, language)}>
          {text.restart}
        </Link>
      </section>
    </GuestShell>
  );
}
