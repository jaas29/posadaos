import type { Metadata } from "next";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Ingresar" };

export default function SignInPage() {
  const isLocal = (process.env.POSADA_ENV_MODE ?? "local") === "local";
  return (
    <main id="contenido" tabIndex={-1} className="ui-sign-in">
      <div className="max-w-md space-y-6">
        <div className="space-y-3">
          <p className="flex items-center gap-3 text-2xl font-bold tracking-tight">
            <span className="staff-mark" aria-hidden="true">
              <svg
                className="staff-icon"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              >
                <path d="M4 20C1 8 9 3 20 3c0 11-5 19-16 17Z M4 20 16 8" />
              </svg>
            </span>
            PosadaOS
          </p>
          <h1 className="text-[28px] font-semibold leading-tight tracking-tight">
            Acceso para propietarios y recepción
          </h1>
        </div>
        <div className="ui-sign-in-surface">
          <SignInForm />
        </div>
        {isLocal ? (
          <p className="max-w-sm text-xs text-stone-500">
            Entorno local con datos ficticios. Usuarios de demostración en el README.
          </p>
        ) : null}
      </div>
    </main>
  );
}
