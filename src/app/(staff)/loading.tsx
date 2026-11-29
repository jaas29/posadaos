export default function Loading() {
  return (
    // Rendered inside the staff layout's <main id="contenido">; a second landmark would break the skip link.
    <div aria-busy="true" className="mx-auto w-full max-w-6xl space-y-6 px-6 py-10">
      <p role="status" className="text-sm text-stone-600">
        Cargando…
      </p>
      <div aria-hidden="true" className="h-10 w-64 rounded bg-stone-200" />
      <div aria-hidden="true" className="h-56 rounded-panel border border-stone-200 bg-white" />
    </div>
  );
}
