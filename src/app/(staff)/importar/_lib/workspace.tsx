import type { ReactNode } from "react";
import styles from "./imports.module.css";

export { styles };
export function ImportSteps({ current }: { current: 1 | 2 | 3 | 4 }) {
  return (
    <ol aria-label="Pasos de importación" className={styles.steps}>
      {["Archivo", "Revisar", "Aplicar", "Conciliar"].map((label, index) => (
        <li key={label} aria-current={current === index + 1 ? "step" : undefined}>
          <span className="mr-2 tabular-nums">{index + 1}.</span>
          {label}
        </li>
      ))}
    </ol>
  );
}
export function FileContext({ children }: { children?: ReactNode }) {
  return (
    <div className={styles.source}>
      <strong>Reporte de Cloudbeds · Archivo</strong>
      <span>Fecha de exportación: desconocida</span>
      <span>Cobertura no verificada</span>
      {children}
    </div>
  );
}
export function ImportCounts({ items }: { items: [string, number, string][] }) {
  return (
    <dl className={styles.counts}>
      {items.map(([label, value, testId]) => (
        <div key={testId}>
          <dt>{label}</dt>
          <dd data-testid={testId}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
/** Exception-first presentation only; no change to the import plan or apply order. */
export function reviewPriority(outcome: string) {
  return (
    (
      {
        changed_since_import: 0,
        update: 0,
        updated: 0,
        quarantined: 1,
        duplicate_in_file: 2,
        new: 3,
        created: 3,
        already_imported: 4,
      } as Record<string, number>
    )[outcome] ?? 0
  );
}
