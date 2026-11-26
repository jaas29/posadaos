import type { Metadata } from "next";
import { authorize } from "@/modules/access";

import styles from "./_lib/assistant.module.css";
import { Alert } from "@/ui/alert";
import { requireStaff } from "../staff-context";
import { AskPanel } from "./_lib/panels";
import { getAssistantAvailability } from "./_lib/services";

export const metadata: Metadata = { title: "Asistente" };

export default async function AssistantPage() {
  const { actor } = await requireStaff();
  if (!authorize(actor, "reservations.view")) {
    return (
      <Alert tone="error" title="Acción no permitida">
        Su rol no puede consultar los datos del hotel con el asistente.
      </Alert>
    );
  }
  const availability = await getAssistantAvailability();
  return (
    <div className={styles.page}>
      <div className={styles.context}>
        <span>ASISTENTE POSADA · {actor.property.name}</span>
        <span>
          {availability.isDemo
            ? "Demostración · texto simulado sin modelo de IA"
            : "Solo sugerencias · consulta al pulsar Preguntar"}
        </span>
      </div>
      <header className={styles.welcome}>
        <div className={styles.orbit} aria-hidden="true">
          <div className={styles.orb}>
            <i />
            <i />
          </div>
        </div>
        <p className={styles.calm}>Un poco más de calma en su día</p>
        <h1>
          Hola, {actor.displayName.split(" ")[0]}.<span>¿En qué le ayudo hoy?</span>
        </h1>
        <p>
          Las preguntas del hotel, en un solo lugar.
          <br />
          Consulte, entienda y prepare su siguiente paso.
        </p>
      </header>
      <AskPanel availability={availability} />
      <p className={styles.boundary}>
        El asistente solo lee los datos de este hotel que su rol permite consultar. No crea ni
        cambia reservas, tarifas, cobros, mensajes ni tareas. Las propuestas abren formularios
        normales que vuelven a comprobar permisos, precios y disponibilidad.
      </p>
    </div>
  );
}
