import { loadFullInboundsDashboard } from "@/app/(main)/dashboard/envios-full/_lib/load-full-inbounds-dashboard";
import { loadProductsDashboard } from "@/app/(main)/dashboard/produtos/_lib/load-products-dashboard";
import { loadSalesDashboard } from "@/app/(main)/dashboard/vendas/_lib/load-sales-dashboard";
import { createClient } from "@/lib/supabase/server";
import type { FullApiOverview } from "@/lib/mercadolivre/full-overview";
import { loadAlertsDashboard } from "@/app/(main)/dashboard/alertas/_lib/load-alerts-dashboard";

function shiftDate(date: string, days: number) {
  const value = new Date(`${date}T12:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function validDate(value: string | undefined) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const timestamp = Date.parse(`${value}T12:00:00Z`);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
}

function buildMonthComparison(sales: NonNullable<Awaited<ReturnType<typeof loadSalesDashboard>>>, requestedStart?: string, requestedEnd?: string) {
  const asOf = sales.coverage.maxCompleteDate;
  if (!asOf) return null;
  const defaultStart = `${asOf.slice(0, 8)}01`;
  const defaultEnd = asOf;
  const earliest = sales.coverage.minCompleteDate ?? defaultStart;
  const proposedStart = validDate(requestedStart) ? requestedStart! : defaultStart;
  const proposedEnd = validDate(requestedEnd) ? requestedEnd! : defaultEnd;
  const start = proposedStart > asOf || proposedStart < earliest ? (proposedStart < earliest ? earliest : asOf) : proposedStart;
  const end = proposedEnd > asOf ? asOf : proposedEnd < start ? start : proposedEnd;
  const days = Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86_400_000) + 1;
  const previousStart = shiftDate(start, -days);
  const completeRevenue = new Map(sales.daily.filter((row) => row.coverageStatus === "complete" && row.date).map((row) => [row.date as string, row.revenue]));
  const daily = Array.from({ length: days }, (_, index) => {
    const date = shiftDate(start, index);
    const previousDate = shiftDate(previousStart, index);
    return { date, label: date.slice(8, 10) + "/" + date.slice(5, 7), current: completeRevenue.get(date) ?? null, previous: completeRevenue.get(previousDate) ?? null };
  });
  const currentRevenue = daily.reduce((sum, row) => sum + (row.current ?? 0), 0);
  const previousRevenue = daily.reduce((sum, row) => sum + (row.previous??0), 0);
  return { asOf, earliest, start, end, previousStart, previousEnd: shiftDate(start, -1), currentRevenue, previousRevenue, currentDays:daily.filter(r=>r.current!==null).length, previousDays:daily.filter(r=>r.previous!==null).length, daily };
}

export async function loadMainDashboard(filters: { start?: string; end?: string } = {}) {
  const supabase=await createClient();
  const [sales, products, inbounds, alerts, fullResult] = await Promise.all([
    loadSalesDashboard(),
    loadProductsDashboard(),
    loadFullInboundsDashboard(),
    loadAlertsDashboard(),
    supabase.rpc("get_full_api_overview"),
  ]);

  if (!sales || !products || !inbounds) return null;

  const fullApi=fullResult.error?null:fullResult.data as FullApiOverview|null;
  const fullStock = fullApi ? fullApi.summary.physical : products.products.reduce((sum, product) => sum + product.fullStock, 0);
  const affectedProducts = products.products
    .filter((product) => product.stockTimeAffected > 0)
    .sort((left, right) => right.stockTimeAffected - left.stockTimeAffected)
    .slice(0, 8);

  return {
    sales,
    monthComparison: buildMonthComparison(sales, filters.start, filters.end),
    products,
    inbounds,
    alerts,
    fullStock,
    fullApi,
    affectedProducts,
  };
}

export type MainDashboardData = NonNullable<Awaited<ReturnType<typeof loadMainDashboard>>>;
