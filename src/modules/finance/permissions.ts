import type { Permission } from "@/contracts/access";
import type { PostableKind } from "./validation";

/** Permission each ledger operation needs; finance_mutate enforces the same mapping. */
export const KIND_PERMISSION: Record<PostableKind, Permission> = {
  charge: "finance.post",
  tax: "finance.post",
  payment: "payments.record",
  refund: "finance.refund",
  adjustment: "finance.reverse",
};
export const OPEN_FOLIO_PERMISSION: Permission = "finance.post";
export const REVERSE_PERMISSION: Permission = "finance.reverse";
/** Import reconciliation is an elevated owner action (P04/P07 decision). */
export const RECONCILE_PERMISSION: Permission = "finance.reverse";
