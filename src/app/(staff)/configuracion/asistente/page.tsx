import type { Metadata } from "next";
import { HOTEL_TOPICS, TOPIC_LABELS } from "@/modules/property";
import { createAssistantStore, selectProvider } from "@/modules/assistant";
import { StateLabel } from "@/ui/workspace";
import { Alert } from "@/ui/alert";
import { FactForm, RemoveFactForm } from "../_lib/forms";
import { requireConfigPage } from "../_lib/services";
import { ConfigShell, Section, SavedValues, EditSection } from "../_lib/shell";

export const metadata: Metadata = { title: "Datos del hotel · Configuración" };

const topics = HOTEL_TOPICS.map((t) => ({ value: t, label: TOPIC_LABELS[t] }));

export default async function FactsConfigPage({
  searchParams,
}: {
  searchParams: Promise<{ resultado?: string }>;
}) {
  const { config, allowed, actor, client } = await requireConfigPage("property.configure");
  const { resultado } = await searchParams;
  const facts = allowed ? await config.listHotelFacts() : [];
  const settings = allowed ? await createAssistantStore(client, actor).getSettings() : null;
  const selected = settings?.status === "ok" ? selectProvider(actor, settings.data) : null;
  return (
    <ConfigShell
      current="/configuracion/asistente"
      title={`Datos del hotel · ${actor.property.name}`}
      description="Horarios, políticas y servicios que el asistente puede citar al sugerir respuestas. Lo que no esté aquí, el asistente lo marca como desconocido."
      resultado={resultado}
      allowed={allowed}
      deniedMessage="Solo un propietario/a puede editar los datos del hotel."
    >
      <Section title="Asistente · modo actual">
        {!selected ? (
          <Alert tone="error">
            No se pudo leer la configuración del asistente. Su modo es desconocido.
          </Alert>
        ) : selected.state === "unavailable" ? (
          <Alert>{selected.message}</Alert>
        ) : (
          <SavedValues
            items={[
              {
                label: "Modo",
                value: (
                  <StateLabel tone={selected.isDemo ? "attention" : "information"}>
                    {selected.isDemo
                      ? "Demostración determinista · sin inferencia pagada"
                      : "Modelo configurado · uso con costo"}
                  </StateLabel>
                ),
              },
              { label: "Modelo", value: selected.provider.model },
            ]}
          />
        )}
        <p className="text-sm text-stone-600">
          Abrir esta página o guardar un dato no consulta al modelo. El asistente solo genera
          sugerencias; las acciones se revisan y envían desde formularios normales.
        </p>
      </Section>
      {!facts ? (
        <Alert tone="error">No se pudieron cargar los datos del hotel. Recargue la página.</Alert>
      ) : (
        <>
          {facts.length === 0 ? (
            <Alert>
              Todavía no hay datos del hotel. El asistente responderá que no los conoce.
            </Alert>
          ) : null}
          <ul className="space-y-4" data-testid="facts">
            {facts.map((fact) => (
              <li key={fact.key}>
                <Section title={fact.label}>
                  <SavedValues
                    items={[
                      { label: "Tema", value: TOPIC_LABELS[fact.topic] },
                      { label: "Texto en español", value: fact.es },
                      { label: "Texto en inglés", value: fact.en || "No registrado" },
                    ]}
                  />
                  <EditSection label={`Editar dato ${fact.label}`}>
                    <FactForm fact={fact} topics={topics} />
                    <div className="mt-4">
                      <RemoveFactForm factKey={fact.key} label={fact.label} />
                    </div>
                  </EditSection>
                </Section>
              </li>
            ))}
          </ul>
          <Section title="Nuevo dato">
            <FactForm topics={topics} />
          </Section>
        </>
      )}
    </ConfigShell>
  );
}
