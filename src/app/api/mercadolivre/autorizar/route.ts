import type { NextRequest } from "next/server";

import { startOAuth } from "../_lib/integration";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  return startOAuth(request);
}
