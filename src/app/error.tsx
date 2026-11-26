"use client";
import { Button } from "@/ui/button";
import { Alert } from "@/ui/alert";
export default function ErrorPage({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <main
      id="contenido"
      tabIndex={-1}
      className="mx-auto max-w-2xl space-y-6 rounded-panel border border-stone-200 bg-white px-6 py-12"
    >
      <h1 className="text-2xl font-semibold">No se pudo cargar la página</h1>
      <Alert tone="error">
        Intente de nuevo. No dé por confirmada una operación sin revisar su resultado.
      </Alert>
      <Button type="button" onClick={reset}>
        Intentar de nuevo
      </Button>
    </main>
  );
}
