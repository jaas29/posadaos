"use client";

import type { Route } from "next";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";

export interface NavItem {
  href: string;
  label: string;
  icon:
    | "hoy"
    | "calendario"
    | "reservas"
    | "huespedes"
    | "operaciones"
    | "folios"
    | "tarifas"
    | "reportes"
    | "mensajes"
    | "asistente"
    | "canales"
    | "experiencias"
    | "importar"
    | "configuracion";
}
export interface NavGroup {
  label: string;
  items: NavItem[];
}

/** Native disclosure with ordinary links: Tab navigation, Escape and outside-click dismissal. */
export function SidebarNav({
  groups,
  identity,
  profile,
}: {
  groups: NavGroup[];
  identity: React.ReactNode;
  profile: React.ReactNode;
}) {
  const pathname = usePathname();
  const disclosure = useRef<HTMLDetailsElement>(null);
  const all = groups.flatMap((group) => group.items);
  const active = all
    .filter((item) => pathname === item.href || pathname.startsWith(`${item.href}/`))
    .sort((a, b) => b.href.length - a.href.length)[0];

  useEffect(() => {
    const media = window.matchMedia("(min-width: 901px)");
    const update = () => {
      if (disclosure.current) disclosure.current.open = media.matches;
    };
    update();
    media.addEventListener("change", update);
    const close = (event: PointerEvent) => {
      if (
        !media.matches &&
        disclosure.current &&
        !disclosure.current.contains(event.target as Node)
      )
        disclosure.current.open = false;
    };
    document.addEventListener("pointerdown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      media.removeEventListener("change", update);
    };
  }, []);
  function link(item: NavItem) {
    return (
      <Link
        href={item.href as Route}
        aria-current={active?.href === item.href ? "page" : undefined}
        className="staff-nav-link"
        onClick={() => {
          if (disclosure.current && window.matchMedia("(max-width:900px)").matches)
            disclosure.current.open = false;
        }}
      >
        <NavIcon name={item.icon} />
        <span>{item.label}</span>
      </Link>
    );
  }
  const grouped = () =>
    groups.map((group) => (
      <div key={group.label} className="staff-nav-group">
        <p className="staff-nav-label">{group.label}</p>
        {group.items.map((item) => (
          <div key={item.href}>{link(item)}</div>
        ))}
      </div>
    ));
  return (
    <nav aria-label="Principal" className="staff-nav">
      <details
        ref={disclosure}
        className="staff-mobile-menu"
        onKeyDown={(event) => {
          if (
            event.key === "Escape" &&
            disclosure.current?.open &&
            window.matchMedia("(max-width:900px)").matches
          ) {
            event.preventDefault();
            disclosure.current.open = false;
            disclosure.current.querySelector("summary")?.focus();
          }
        }}
      >
        <summary>Menú</summary>
        <div className="staff-nav-popover">
          {identity}
          {grouped()}
          {profile}
        </div>
      </details>
    </nav>
  );
}

export function NavIcon({ name }: { name: string }) {
  const paths: Record<string, string> = {
    hoy: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
    calendario: "M4 5h16v16H4z M8 3v5 M16 3v5 M4 10h16",
    reservas: "M6 3h12v18H6z M9 7h6 M9 11h6 M9 15h4",
    huespedes:
      "M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8 M2 21v-3a6 6 0 0 1 12 0v3 M17 4a4 4 0 0 1 0 7 M17 15a5 5 0 0 1 5 5",
    operaciones: "M4 20C1 8 9 3 20 3c0 11-5 19-16 17Z M4 20 16 8",
    mensajes: "M3 4h18v13H8l-5 4z M7 8h10 M7 12h6",
    folios: "M3 5h16v15H3z M3 5V3h13 M15 11h6v5h-6z",
    tarifas: "M3 3h8l10 10-8 8L3 11z M7 7h.01",
    reportes: "M4 3v18h17 M8 16v-6 M13 16V5 M18 16V8",
    asistente: "m12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3z",
    canales: "M6 12h12 M6 5v14 M18 5v14 M3 5h6 M15 19h6",
    experiencias:
      "M12 3v2 M12 19v2 M3 12h2 M19 12h2 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2 M12 7a5 5 0 1 0 0 10 5 5 0 0 0 0-10",
    importar: "M4 3h10l6 6v12H4z M14 3v6h6 M12 11v7 M9 15l3 3 3-3",
    configuracion:
      "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M5 19l2-2 M17 7l2-2",
  };
  return (
    <svg
      className="staff-icon"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={paths[name] ?? paths.operaciones} />
    </svg>
  );
}

export function Brand() {
  return (
    <Link href="/hoy" className="staff-brand" aria-label="PosadaOS · Hoy">
      <span className="staff-mark">
        <NavIcon name="operaciones" />
      </span>
      <span>
        posada<span className="font-normal">os</span>
      </span>
    </Link>
  );
}

export function StaffTopbar({ groups }: { groups: NavGroup[] }) {
  const pathname = usePathname();
  const group = groups.find((g) =>
    g.items.some((i) => pathname === i.href || pathname.startsWith(`${i.href}/`)),
  );
  const active = group?.items.find((i) => pathname === i.href || pathname.startsWith(`${i.href}/`));
  return (
    <header className="staff-topbar">
      <p>
        {group?.label ?? "Hotel"}
        <span aria-hidden="true"> / </span>
        <strong>{active?.label ?? "Recepción"}</strong>
      </p>
      <Link href="/asistente" className="staff-assistant">
        <span className="bosque-mini-orb" aria-hidden="true" />
        <span>Tu asistente</span>
      </Link>
    </header>
  );
}
