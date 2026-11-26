import Link from "next/link";
import { buttonClass } from "@/ui/button";
export default function NotFound() {
  return (
    <main
      id="contenido"
      tabIndex={-1}
      className="mx-auto max-w-2xl space-y-5 rounded-panel border border-stone-200 bg-white px-6 py-12"
    >
      <h1 className="text-2xl font-semibold">Página no encontrada</h1>
      <p className="text-stone-600">Revise el enlace o vuelva a su jornada.</p>
      <Link href="/hoy" className={buttonClass("secondary")}>
        Volver a Hoy
      </Link>
    </main>
  );
}
