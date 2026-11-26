import type { Metadata } from "next";
import InboxPage from "../page";

export const metadata: Metadata = { title: "Conversación" };

export default async function ThreadPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{
    resultado?: string;
    q?: string;
    canal?: string;
    pendientes?: string;
    desde?: string;
  }>;
}) {
  const [{ id }, query] = await Promise.all([params, searchParams]);
  return <InboxPage searchParams={Promise.resolve({ ...query, conversacion: id })} />;
}
