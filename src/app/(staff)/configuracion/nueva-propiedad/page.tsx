import type { Metadata } from "next";
import { COMMON_TIMEZONES } from "@/modules/property";
import Link from "next/link";
import { NewPropertyForm } from "../_lib/forms";
import { requireConfigPage } from "../_lib/services";
import { ConfigShell, Section } from "../_lib/shell";

export const metadata: Metadata = { title: "Nueva propiedad · Configuración" };

export default async function NewPropertyPage() {
  const { allowed } = await requireConfigPage("property.configure");
  return (
    <ConfigShell
      current="/configuracion/nueva-propiedad"
      title="Nueva propiedad"
      description="Cree otra propiedad en esta instalación. Usted queda como su propietario/a; ningún dato de la propiedad actual se copia. Después configure habitaciones, monedas, datos del hotel y personal."
      allowed={allowed}
      deniedMessage="Solo un propietario/a puede crear propiedades."
    >
      <Section title="Datos básicos">
        <NewPropertyForm timezones={COMMON_TIMEZONES.map((z) => ({ value: z, label: z }))} />
      </Section>
      <Section title="Después de crearla">
        <p className="text-sm text-stone-600">
          Al guardar se abrirá el perfil de la nueva propiedad. Revise sus registros antes de
          usarla; no se copian habitaciones, políticas ni accesos.
        </p>
        <ol className="list-decimal space-y-3 pl-5 text-sm">
          <li>Confirme el perfil y las monedas habilitadas.</li>
          <li>Registre los códigos, tipos y capacidades reales de las habitaciones.</li>
          <li>Guarde únicamente los datos del hotel que conoce.</li>
          <li>Dé acceso al personal que corresponda.</li>
        </ol>
        <p className="text-sm">
          ¿Quiere seguir en la propiedad actual?{" "}
          <Link href="/configuracion" className="text-brand-700 underline">
            Volver al perfil
          </Link>
          .
        </p>
      </Section>
    </ConfigShell>
  );
}
