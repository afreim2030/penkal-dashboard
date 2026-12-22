import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
export async function GET() {
  const supabase = await createClient();
  const [legacy, api] = await Promise.all([
    supabase.rpc("get_full_replenishment_data"),
    supabase.rpc("get_full_api_overview"),
  ]);
  if (legacy.error || api.error) return NextResponse.json({message: legacy.error?.message ?? api.error?.message}, {status:500});
  return NextResponse.json({ ...legacy.data, api: api.data });
}
