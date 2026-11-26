import { PageHeader } from "@/ui/workspace";
import { Alert } from "@/ui/alert";

export function NotAllowed({ message }: { message?: string }) {
  return (
    <div className="max-w-xl space-y-4">
      <PageHeader title="Importar" description="Datos de Cloudbeds · Acceso restringido" />
      <Alert tone="error" title="Acción no permitida">
        {message ?? "Solo un propietario/a con permiso de migración puede importar datos."}
      </Alert>
    </div>
  );
}
