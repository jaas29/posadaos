// Payments module public interface (P08): provider-neutral hosted-checkout collection and
// refund boundary. Staff create checkout attempts and refund requests; only authenticated
// provider evidence (signed webhook or server-side verification) changes money state, and
// it posts to the folio through the finance processor primitive exactly once. The only
// implemented provider is the simulated TEST provider; the real processor is unknown (G-PAY).
export * from "./config";
export * from "./types";
export * from "./signature";
export {
  createPaymentService,
  mapPaymentError,
  CREATE_LINK_PERMISSION,
  REFUND_PERMISSION,
  type PaymentAttemptView,
  type PaymentEventView,
  type PaymentRefundView,
  type PaymentService,
} from "./service";
export {
  applyEvidence,
  attemptStateByReference,
  completeCheckoutCreation,
  loadAttempt,
  verifyAttempt,
  verifyRefund,
  type ApplyOutcome,
  type EvidenceResult,
  type TrustedAttempt,
  type VerifyOutcome,
} from "./trusted";
export {
  createSimulatedProvider,
  newEventId,
  signSimulatedWebhook,
  simulatedEvidence,
  MAX_WEBHOOK_BYTES,
  type FetchLike,
  type HostedCheckoutView,
  type SimulatedFaults,
  type SimulatedProvider,
  type SimulatedWebhookBody,
} from "./simulated";
export {
  receivePaymentWebhook,
  resolvePaymentProvider,
  type PaymentWebhookResponse,
} from "./webhook";
