import { json } from "../_lib/integration";

export const runtime = "nodejs";

// Manual mode: notifications may still be delivered by Mercado Livre, but are
// acknowledged without storing payloads, scheduling work or querying its API.
export function GET() {
  return json({ endpoint: "mercadolivre-webhook", status: "disponivel", metodo: "POST", modo: "manual" });
}

export function POST() {
  return json({ received: true, modo: "manual", processed: false });
}
