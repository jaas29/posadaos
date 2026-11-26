// SIMULATED TEST PROVIDER hosted checkout page (P08). Stands in for a processor's hosted
// payment page. It has NO card fields: nothing card-like is ever typed into PosadaOS.
import type { Metadata } from "next";
import { formatFinanceMoney } from "@/modules/finance";
import {
  readPaymentConfig,
  resolvePaymentProvider,
  type SimulatedProvider,
} from "@/modules/payments";
import { localChannelPool } from "@/platform/local-db";
import { Alert } from "@/ui/alert";
import styles from "../../payment.module.css";
import { Button } from "@/ui/button";
import { completeSimulatedCheckout } from "./actions";

export const metadata: Metadata = { title: "Pago de prueba (simulado)" };
export const dynamic = "force-dynamic";

export default async function SimulatedCheckoutPage({
  params,
}: {
  params: Promise<{ ref: string }>;
}) {
  const { ref } = await params;
  const config = readPaymentConfig();
  const sql = config.state === "configured" ? await localChannelPool() : null;
  const provider = resolvePaymentProvider(config, sql) as SimulatedProvider | null;
  const checkout = provider ? await provider.getHostedCheckout(ref) : null;
  return (
    <main id="contenido" tabIndex={-1} className={styles.page}>
      <header className={styles.heading}>
        <p className={styles.eyebrow}>POSADAOS / SIMULACIÓN</p>
        <h1>Pago simulado</h1>
        <p className={styles.note}>Prueba con datos ficticios. Sin movimiento de dinero real.</p>
      </header>
      <div className={styles.banner} data-testid="test-mode-banner">
        MODO DE PRUEBA · Procesador simulado. No se cobra dinero real y no se pide ninguna tarjeta.
      </div>
      {!checkout ? (
        <Alert tone="error" title="Enlace no disponible">
          Este enlace de pago no existe o el procesador simulado no está configurado.
        </Alert>
      ) : (
        <section
          className={styles.surface}
          data-testid="hosted-checkout"
          data-status={checkout.status}
        >
          <p className="text-sm text-stone-700">{checkout.description}</p>
          <p className={styles.amount} data-testid="hosted-amount">
            {formatFinanceMoney(checkout.amountMinor, checkout.currency)}
          </p>
          {checkout.status === "open" || checkout.status === "declined" ? (
            <form action={completeSimulatedCheckout} className="flex flex-wrap gap-3">
              <input type="hidden" name="reference" value={checkout.reference} />
              {checkout.status === "declined" ? (
                <p className="w-full text-sm text-amber-800">
                  El intento anterior fue rechazado. Puede reintentar.
                </p>
              ) : null}
              <Button type="submit" name="outcome" value="approve">
                Pagar con tarjeta de prueba aprobada
              </Button>
              <Button type="submit" name="outcome" value="decline" variant="secondary">
                Simular rechazo
              </Button>
            </form>
          ) : (
            <Alert
              tone="info"
              title={checkout.status === "paid" ? "Pago ya realizado" : "Enlace vencido"}
            >
              {checkout.status === "paid"
                ? "Este enlace ya se pagó."
                : "Este enlace venció. Solicite uno nuevo al hotel."}
            </Alert>
          )}
        </section>
      )}
    </main>
  );
}
