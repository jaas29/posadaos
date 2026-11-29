"use client";

import Script from "next/script";
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Button } from "@/ui/button";
import { Field, Input, Textarea } from "@/ui/field";
import { Alert } from "@/ui/alert";
import { marketingNotice, type BookingLanguage } from "@/modules/direct-booking/contracts";
import type { BookingError } from "@/modules/direct-booking/server";
import { bookingCopy, bookingErrors } from "./copy";
import styles from "./booking.module.css";

type TurnstileApi = {
  render(
    container: HTMLElement,
    options: { sitekey: string; action: string; language: string },
  ): string;
  reset(widget: string): void;
  remove(widget: string): void;
};
const api = () => (window as Window & { turnstile?: TurnstileApi }).turnstile;

function Challenge({
  siteKey,
  language,
  pending,
}: {
  siteKey: string;
  language: BookingLanguage;
  pending: boolean;
}) {
  const target = useRef<HTMLDivElement>(null);
  const id = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const wasPending = useRef(false);
  useEffect(() => {
    const turnstile = api();
    if (!ready || !target.current || !turnstile) return;
    const widget = turnstile.render(target.current, {
      sitekey: siteKey,
      action: "booking",
      language,
    });
    id.current = widget;
    return () => {
      turnstile.remove(widget);
      id.current = null;
    };
  }, [language, ready, siteKey]);
  useEffect(() => {
    if (wasPending.current && !pending && id.current) api()?.reset(id.current);
    wasPending.current = pending;
  }, [pending]);
  return (
    <>
      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
        onReady={() => setReady(true)}
      />
      <div ref={target} />
    </>
  );
}

export function GuestForm({
  action,
  language,
  privacy,
  siteKey,
  confirmed,
}: {
  action: (previous: BookingError | null, form: FormData) => Promise<BookingError | null>;
  language: BookingLanguage;
  privacy: string;
  siteKey?: string;
  confirmed: boolean;
}) {
  const text = bookingCopy[language];
  const [error, formAction, pending] = useActionState(action, null);
  const errorRegion = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (error && !pending) errorRegion.current?.focus();
  }, [error, pending]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const data = new FormData(event.currentTarget);
    startTransition(() => formAction(data));
  }
  return (
    <form action={formAction} onSubmit={submit} className="mt-5 space-y-4" aria-busy={pending}>
      {error ? (
        <div ref={errorRegion} tabIndex={-1}>
          <Alert tone="error">{bookingErrors[language][error]}</Alert>
        </div>
      ) : null}
      <Field label={text.name} htmlFor="guest-name">
        <Input id="guest-name" name="name" required maxLength={200} autoComplete="name" />
      </Field>
      <Field label={text.email} htmlFor="guest-email">
        <Input
          id="guest-email"
          name="email"
          required
          type="email"
          maxLength={254}
          autoComplete="email"
        />
      </Field>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={text.phone} htmlFor="guest-phone">
          <Input
            id="guest-phone"
            name="phone"
            required
            type="tel"
            minLength={6}
            maxLength={40}
            autoComplete="tel"
          />
        </Field>
        <Field label={text.country} htmlFor="guest-country">
          <Input
            id="guest-country"
            name="country"
            required
            minLength={2}
            maxLength={80}
            autoComplete="country-name"
          />
        </Field>
      </div>
      <Field label={text.notes} htmlFor="guest-notes">
        <Textarea id="guest-notes" name="notes" maxLength={2000} rows={3} />
      </Field>
      <div className={styles.trap} aria-hidden="true" inert>
        <input name="address_line2" tabIndex={-1} autoComplete="off" />
      </div>
      <fieldset className="space-y-3 border-t border-stone-200 pt-4">
        <legend className="sr-only">{text.privacy}</legend>
        <p className="font-semibold">{text.privacy}</p>
        <p id="booking-privacy" className="whitespace-pre-line text-sm text-stone-600">
          {privacy}
        </p>
        <label className="flex min-h-11 items-center gap-3">
          <input
            type="checkbox"
            name="privacy"
            aria-describedby="booking-privacy"
            required
            className="size-5 shrink-0 accent-brand-600"
          />
          {text.consent}
        </label>
        <label className="flex min-h-11 items-center gap-3">
          <input type="checkbox" name="marketing" className="size-5 shrink-0 accent-brand-600" />
          {marketingNotice[language]}
        </label>
      </fieldset>
      {siteKey ? <Challenge siteKey={siteKey} language={language} pending={pending} /> : null}
      <Button type="submit" disabled={pending} className="w-full sm:w-auto">
        {pending ? text.submitting : confirmed ? text.confirm : text.submit}
      </Button>
    </form>
  );
}
