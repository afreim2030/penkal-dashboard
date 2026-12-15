import type { NextRequest } from "next/server";

import { finishOAuth } from "../_lib/integration";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return finishOAuth(request, "saopaulo");
}
