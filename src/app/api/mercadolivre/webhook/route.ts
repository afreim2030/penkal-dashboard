import { createHash } from "node:crypto";

import { getAdminClient, json } from "../_lib/integration";

export const runtime = "nodejs";

const MAX_BYTES = 16384;

export function GET() {
  return json({ endpoint: "mercadolivre-webhook", status: "disponivel", metodo: "POST" });
}

async function readEvent(request: Request): Promise<Record<string, unknown> | null> {
  if (!request.body) return null;
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.length;
      if (bytes > MAX_BYTES) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

export async function POST(request: Request) {
  const appId = process.env.MERCADO_LIVRE_APP_ID;
  const admin = getAdminClient();
  if (!appId || !admin) return json({ error: "Receptor aguardando configuração." }, 503);

  const event = await readEvent(request);
  if (!event) return json({ error: "Notificação inválida." }, 400);
  const sellerId = String(event.user_id ?? "");
  const topic = event.topic;
  const resource = event.resource;
  if (
    String(event.application_id ?? "") !== appId ||
    !/^\d+$/.test(sellerId) ||
    typeof topic !== "string" ||
    !/^[a-z0-9_-]{1,80}$/i.test(topic) ||
    typeof resource !== "string" ||
    resource.length < 1 ||
    resource.length > 500 ||
    !/^\/?[a-z0-9]/i.test(resource) ||
    resource.includes("://") ||
    resource.includes("..")
  ) {
    return json({ error: "Notificação inválida." }, 400);
  }

  // The notification is an untrusted change hint, not a source of sales or stock state.
  // Persist only minimal routing metadata. A future worker must fetch the official API
  // with the account token before acting on any event.
  const eventKey = createHash("sha256")
    .update(JSON.stringify([appId, sellerId, topic, resource, event._id ?? event.id ?? null, event.sent ?? null]))
    .digest("hex");
  try {
    const { error } = await admin.rpc("enqueue_mercado_livre_notification", {
      p_seller_id: sellerId,
      p_event_key: eventKey,
      p_topic: topic,
      p_resource: resource,
    });
    if (error) return json({ error: "Não foi possível registrar a notificação." }, 503);
    // Unknown sellers are ignored by the RPC. Retries of the same event are deduplicated.
    return json({ received: true });
  } catch {
    return json({ error: "Não foi possível registrar a notificação." }, 503);
  }
}
