import { createClient } from "@/lib/supabase/server";

export interface AdsRankRow {
  campaignName?: string;
  mlb?: string | null;
  title?: string;
  status?: string | null;
  investment: number;
  revenue: number;
  impressions: number;
  clicks: number;
  sales: number;
  salesComplete?: boolean;
  apiUnits?: number;
  ctr?: number;
  cpc?: number;
  acos: number | null;
  roas: number | null;
}

export interface AdsDashboardData {
  period: { start: string; end: string } | null;
  coverage?: { apiDays: number; sheetDays: number; detailDays?: number; requestedDays: number };
  summary: {
    investment: number;
    revenue: number;
    impressions: number;
    clicks: number;
    sales: number;
    salesComplete?: boolean;
    apiUnits?: number;
    directSales: number;
    indirectSales: number;
    campaigns: number;
    rows: number;
    ctr: number;
    cpc: number;
    acos: number | null;
    roas: number | null;
  };
  campaigns: AdsRankRow[];
  listings: AdsRankRow[];
}

export async function loadAdsDashboard(start?: string, end?: string): Promise<AdsDashboardData | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("get_ads_dashboard_data", { p_start: start ?? null, p_end: end ?? null });
  if (error) throw new Error(`Não foi possível carregar Publicidade: ${error.message}`);
  if (!data || typeof data !== "object") return null;
  const dashboard = data as AdsDashboardData;
  const mlbs = [...new Set(dashboard.listings.map((row) => row.mlb).filter((mlb): mlb is string => Boolean(mlb)))];
  const statuses = new Map<string, string | null>();
  for (let index = 0; index < mlbs.length; index += 100) {
    const { data: listings, error: listingsError } = await supabase
      .from("listings")
      .select("mlb,status")
      .in("mlb", mlbs.slice(index, index + 100));
    if (listingsError) throw new Error(`Não foi possível conferir o status dos anúncios: ${listingsError.message}`);
    for (const listing of listings ?? []) statuses.set(listing.mlb, listing.status);
  }
  return {
    ...dashboard,
    listings: dashboard.listings
      .map((row) => ({ ...row, status: row.mlb ? statuses.get(row.mlb) ?? null : null }))
      .filter((row) => {
        const status = row.status?.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase();
        return status !== "excluido" && status !== "deleted" && status !== "closed";
      }),
  };
}
