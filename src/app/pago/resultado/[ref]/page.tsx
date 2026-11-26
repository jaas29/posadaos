// Guest return page after a hosted checkout (P08). Display only: it reads the state that
// verified provider evidence produced and NEVER marks a payment as settled itself.
import type { Metadata } from "next";
import { formatFinanceMoney } from "@/modules/finance";
import { attemptStateByReference, readPaymentConfig } from "@/modules/payments";
import { localChannelPool } from "@/platform/local-db";
import { Alert } from "@/ui/alert";
import styles from "../../payment.module.css";

export const metadata: Metadata = { title: "Resultado del pago" };
export const dynamic = "force-dynamic";

export default async function PaymentReturnPage({ params }: { params: Promise<{ ref: string }> }) {
  const { ref } = await params;
  const config = readPaymentConfig();
  const sql = config.state === "configured" ? await localChannelPool() : null;
  const attempt =
    sql && config.state === "configured" && /^[A-Za-z0-9_-]{1,200}$/.test(ref)
      ? await attemptStateByReference(sql, config.provider, ref).catch(() => null)
      : null;
  const confirmed = attempt?.state === "paid";
  return (
    <main id="contenido" tabIndex={-1} className={styles.page}>
      <header className={styles.heading}>
        <p className={styles.eyebrow}>POSADAOS / PAGO</p>
        <h1>Resultado del pago</h1>
        <p className={styles.note}>Consulte el estado comunicado por el procesador.</p>
      </header>
      {config.state === "configured" && config.mode === "test" ? (
        <div className={styles.banner}>MODO DE PRUEBA · No se cobró dinero real.</div>
      ) : null}
      <div
        className={styles.surface}
        data-testid="payment-return"
        data-state={attempt?.state ?? "unknown"}
      >
        {!attempt ? (
          <Alert tone="info" title="Pago en verificación">
            Aún no tenemos confirmación del procesador. El hotel verá el resultado cuando el
            procesador lo confirme.
          </Alert>
        ) : confirmed ? (
          <Alert tone="success" title="Pago confirmado por el procesador">
            Recibimos la confirmación de {formatFinanceMoney(attempt.amountMinor, attempt.currency)}
            . Gracias.
          </Alert>
        ) : attempt.state === "partially_paid" ? (
          <Alert tone="warning" title="Pago parcial confirmado por el procesador">
            El procesador informó un pago parcial. Consulte al hotel para revisar el importe
            recibido y el saldo pendiente.
          </Alert>
        ) : attempt.state === "overpaid" ? (
          <Alert tone="warning" title="Pago superior al solicitado">
            El procesador informó un pago superior al solicitado. Consulte al hotel para revisar la
            diferencia. Esto no autoriza un reembolso.
          </Alert>
        ) : attempt.state === "declined" ? (
          <Alert tone="error" title="Pago rechazado">
            El procesador rechazó el pago. Puede volver a intentarlo con el mismo enlace.
          </Alert>
        ) : (
          <Alert tone="info" title="Pago pendiente de confirmación">
            Esta página no confirma pagos. El hotel registrará el pago solo cuando el procesador lo
            confirme.
          </Alert>
        )}
      </div>
      <p className={styles.note}>
        Volver a esta página no acredita un pago. Si necesita ayuda, consulte al hotel por el medio
        habitual.
      </p>
    </main>
  );
}
