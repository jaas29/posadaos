import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { Alert } from "@/ui/alert";
import { PageHeader } from "@/ui/workspace";
import styles from "./settings.module.css";

const TABS: { href: string; label: string }[] = [
  { href: "/configuracion", label: "Perfil y monedas" },
  { href: "/configuracion/habitaciones", label: "Habitaciones" },
  { href: "/configuracion/asistente", label: "Datos del hotel" },
  { href: "/configuracion/canales", label: "Cuentas de canal" },
  { href: "/configuracion/reservas-directas", label: "Reservas directas" },
  { href: "/configuracion/personal", label: "Personal" },
  { href: "/configuracion/nueva-propiedad", label: "Nueva propiedad" },
];

const OUTCOMES: Record<string, string> = {
  perfil: "Perfil guardado.",
  moneda: "Moneda guardada.",
  "moneda-quitada": "Moneda quitada.",
  tipo: "Tipo de habitación guardado.",
  habitacion: "Habitación guardada. La disponibilidad se recalculó.",
  dato: "Dato del hotel guardado. El asistente lo usará en sus sugerencias.",
  "dato-quitado": "Dato del hotel quitado.",
  cuenta: "Cuenta de canal guardada. Las credenciales siguen en las variables de entorno.",
  "correo-prueba": "Correo de prueba puesto en cola.",
  creado:
    "Usuario creado con acceso a esta propiedad. Entréguele la contraseña inicial en privado.",
  vinculado: "Acceso otorgado a un usuario existente (su contraseña no cambió).",
  revocado: "Acceso revocado. La persona ya no puede ver datos de esta propiedad.",
  reactivado: "Acceso reactivado.",
  "propiedad-creada":
    "Propiedad creada. Usted es su propietario/a y ahora trabaja en ella. Configure habitaciones, datos y personal.",
};

export function ConfigShell({
  current,
  title,
  description,
  resultado,
  allowed,
  deniedMessage,
  children,
}: {
  current: string;
  title: string;
  description: ReactNode;
  resultado?: string;
  allowed: boolean;
  deniedMessage: string;
  children: ReactNode;
}) {
  return (
    <div className={styles.page}>
      <PageHeader
        title="Configuración"
        eyebrow="Propiedad / Administración"
        description="Datos del hotel, equipo y cuentas de canal."
      />
      <div className={styles.layout}>
        <nav aria-label="Secciones de configuración" className={styles.index}>
          <p>Esta propiedad</p>
          {TABS.map((tab) => (
            <Link
              key={tab.href}
              href={tab.href as Route}
              aria-current={tab.href === current ? "page" : undefined}
            >
              {tab.label}
            </Link>
          ))}
        </nav>
        <div className={styles.content}>
          <header className={styles.heading}>
            <h2>{title}</h2>
            <div>{description}</div>
          </header>
          {resultado && OUTCOMES[resultado] ? (
            <div data-testid="config-success">
              <Alert tone="success">{OUTCOMES[resultado]}</Alert>
            </div>
          ) : null}
          {allowed ? children : <Alert>{deniedMessage}</Alert>}
        </div>
      </div>
    </div>
  );
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className={styles.section}>
      <h3>{title}</h3>
      {children}
    </section>
  );
}

/** Stored values only; the caller supplies the authoritative labels and content. */
export function SavedValues({ items }: { items: { label: string; value: ReactNode }[] }) {
  return (
    <dl className={styles.values}>
      {items.map((item) => (
        <div key={item.label}>
          <dt>{item.label}</dt>
          <dd>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function EditSection({ label, children }: { label: string; children: ReactNode }) {
  return (
    <details className={styles.edit}>
      <summary>{label}</summary>
      <div>{children}</div>
    </details>
  );
}
