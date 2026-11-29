"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

export function EmailSendStatus({ message, pending }: { message: string; pending: boolean }) {
  const router = useRouter();
  useEffect(() => {
    if (!pending) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, 10_000);
    return () => clearInterval(timer);
  }, [pending, router]);

  return (
    <p role="status" data-testid="email-last-send">
      {message}
    </p>
  );
}
