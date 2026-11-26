import { DEMO_BANNER_TEXT, isDemoMode } from "@/platform/demo-mode";

/** Visible on every page when POSADA_DEMO_MODE=1. */
export function DemoBanner() {
  if (!isDemoMode()) return null;
  return (
    <div
      role="status"
      data-testid="demo-banner"
      className="border-b border-attention/30 bg-attention-surface px-4 py-2 text-sm text-attention"
    >
      {DEMO_BANNER_TEXT}. Instalación de demostración: no use datos reales; los envíos a proveedores
      externos están desactivados.
    </div>
  );
}
