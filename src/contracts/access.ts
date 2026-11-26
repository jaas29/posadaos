// Staff identity and permissions. Defaults per role live in public.role_permissions;
// the database functions enforce the same names (ARCHITECTURE section 8).

export type StaffRole = "owner" | "reception";

export const PERMISSIONS = [
  "reservations.view",
  "reservations.manage",
  "operations.manage",
  "messages.view",
  "payments.record",
  "finance.post",
  "finance.settlement_override",
  "messages.send",
  "finance.refund",
  "finance.reverse",
  "rates.manage",
  "reports.owner",
  "migration.execute",
  "memberships.manage",
  "property.configure",
  "integrations.manage",
] as const;

export type Permission = (typeof PERMISSIONS)[number];

export interface PropertySummary {
  id: string;
  slug: string;
  name: string;
  timezone: string;
  defaultCurrency: string;
  isFixture: boolean;
}

/** Authenticated staff member acting within one property. */
export interface Actor {
  userId: string;
  email: string | null;
  displayName: string;
  role: StaffRole;
  property: PropertySummary;
  permissions: ReadonlySet<Permission>;
}

export const ROLE_LABELS: Record<StaffRole, string> = {
  owner: "Propietario/a",
  reception: "Recepción",
};
