import type { Metadata } from "next";
import { COMMON_TIMEZONES } from "@/modules/property";
import { DataTableFrame, StateLabel } from "@/ui/workspace";
import { Alert } from "@/ui/alert";
import { CurrencyForm, ProfileForm, RemoveCurrencyForm } from "./_lib/forms";
import { requireConfigPage } from "./_lib/services";
import { ConfigShell, Section, SavedValues, EditSection } from "./_lib/shell";

export const metadata: Metadata = { title: "Configuración" };

export default async function ConfigurationPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const { config, allowed, actor } = await requireConfigPage("property.configure");
  const { resultado } = await searchParams;
  const [profile, currencies] = allowed
    ? await Promise.all([config.getProfile(), config.listCurrencies()])
    : [null, null];
  const timezones = [...new Set([...(profile ? [profile.timezone] : []), ...COMMON_TIMEZONES])].map(
    (z) => ({ value: z, label: z }),
  );
  return (
    <ConfigShell
      current="/configuracion"
      title={`Perfil y monedas · ${actor.property.name}`}
      description="Nombre, zona horaria, horarios y monedas habilitadas de esta propiedad. Los montos se guardan en unidades menores según los decimales de cada moneda."
      resultado={resultado}
      allowed={allowed}
      deniedMessage="Solo un propietario/a puede cambiar el perfil de la propiedad."
    >
      {!profile || !currencies ? (
        <Alert tone="error">No se pudo cargar la configuración. Recargue la página.</Alert>
      ) : (
        <>
          <Section title="Perfil guardado">
            <SavedValues
              items={[
                { label: "Propiedad", value: profile.name },
                { label: "Identificador", value: profile.slug },
                {
                  label: "Contexto",
                  value: (
                    <StateLabel tone={profile.isFixture ? "attention" : "neutral"}>
                      {profile.isFixture ? "Propiedad ficticia" : "Propiedad no ficticia"}
                    </StateLabel>
                  ),
                },
                { label: "Zona horaria", value: profile.timezone },
                {
                  label: "Entrada / salida",
                  value: `${profile.checkInTime} / ${profile.checkOutTime}`,
                },
                { label: "Moneda principal", value: profile.defaultCurrency },
              ]}
            />
            <EditSection label="Editar perfil">
              <ProfileForm
                profile={profile}
                timezones={timezones}
                currencies={currencies.map((c) => ({ value: c.currency, label: c.currency }))}
              />
            </EditSection>
          </Section>
          <Section title="Monedas habilitadas">
            <div data-testid="currencies">
              <DataTableFrame caption="Monedas habilitadas de esta propiedad">
                <thead className="text-left text-xs text-stone-500">
                  <tr>
                    <th scope="col" className="py-2">
                      Moneda
                    </th>
                    <th scope="col" className="py-2">
                      Decimales
                    </th>
                    <th scope="col" className="py-2">
                      Uso
                    </th>
                    <th scope="col" className="py-2">
                      <span className="sr-only">Acciones</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {currencies.map((c) => (
                    <tr key={c.currency} className="border-t border-stone-100">
                      <td className="py-2 font-medium">{c.currency}</td>
                      <td className="py-2">{c.scale}</td>
                      <td className="py-2 text-stone-600">
                        {c.currency === profile.defaultCurrency ? "Moneda principal" : "Habilitada"}
                      </td>
                      <td className="py-2 text-right">
                        {c.currency === profile.defaultCurrency ? null : (
                          <RemoveCurrencyForm currency={c.currency} />
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTableFrame>
            </div>
            <p className="text-sm text-stone-600">
              Habilitar una moneda no convierte saldos ni cambia la moneda de movimientos
              anteriores. Los decimales de una moneda en uso no se pueden cambiar.
            </p>
            <CurrencyForm />
          </Section>
        </>
      )}
    </ConfigShell>
  );
}
