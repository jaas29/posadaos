"use client";

import { useState, type ReactNode } from "react";
import { Field, Input } from "@/ui/field";
import { DataTableFrame } from "@/ui/workspace";
import styles from "./communication.module.css";

export function ThreadRegister({
  rows,
}: {
  rows: { id: string; search: string; current: boolean; content: ReactNode }[];
}) {
  const [query, setQuery] = useState("");
  const visible = rows.filter((row) =>
    row.search.toLocaleLowerCase("es").includes(query.toLocaleLowerCase("es")),
  );
  return (
    <div className={styles.register}>
      <div className={styles.search}>
        <Field
          label="Buscar en esta página"
          htmlFor="thread-search"
          hint="Filtra las conversaciones cargadas por huésped o asunto."
        >
          <Input
            id="thread-search"
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </Field>
        {query ? (
          <p role="status">
            {visible.length} de {rows.length} conversaciones cargadas.
          </p>
        ) : null}
      </div>
      <div data-testid="thread-list">
        <DataTableFrame
          caption="Conversaciones de esta página"
          state={
            visible.length === 0 ? (
              <p className={styles.search}>
                Sin coincidencias en esta página. Cambie la búsqueda o la página.
              </p>
            ) : undefined
          }
        >
          <thead className="sr-only">
            <tr>
              <th scope="col">Conversación</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((row) => (
              <tr
                key={row.id}
                data-thread={row.id}
                className={row.current ? styles.selected : undefined}
              >
                <td>{row.content}</td>
              </tr>
            ))}
          </tbody>
        </DataTableFrame>
      </div>
    </div>
  );
}
