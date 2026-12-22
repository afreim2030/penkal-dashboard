"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import type { PerformanceDashboardData, PerformancePeriod, PerformanceRow } from "../_lib/load-performance-dashboard";

const integer = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const percent = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });
const date = (value: string | null) => (value ? value.split("-").reverse().join("/") : "—");
const percentage = (value: number | null | undefined) => percent.format(Number(value ?? 0));

function PeriodCard({ title, period }: { title: string; period: PerformancePeriod | null }) {
  return (
    <Card>
      <CardHeader>
        <CardDescription>{title}</CardDescription>
        <CardTitle>{period ? `${integer.format(period.visits)} visitas` : "Sem histórico completo"}</CardTitle>
      </CardHeader>
      <CardContent className="text-sm">
        {period ? (
          <div className="flex flex-col gap-1">
            <span>
              {integer.format(period.sales)} vendas · {integer.format(period.units)} unidades
            </span>
            <span>
              {currency.format(period.grossSales)} · conversão {percentage(period.conversion)}
            </span>
            <span className="text-muted-foreground text-xs">
              {date(period.start)} até {date(period.end)}
            </span>
          </div>
        ) : (
          "Não há dados utilizáveis neste período."
        )}
      </CardContent>
    </Card>
  );
}
function Ranking({ title, description, rows }: { title: string; description: string; rows: PerformanceRow[] }) {
  const pageSize = 10;
  const [page, setPage] = useState(0);
  const pageCount = Math.ceil(rows.length / pageSize);
  const visibleRows = rows.slice(page * pageSize, (page + 1) * pageSize);

  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Produto</TableHead>
              <TableHead className="text-right">Visitas</TableHead>
              <TableHead className="text-right">Vendas</TableHead>
              <TableHead className="text-right">Conversão</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleRows.map((row, index) => (
              <TableRow key={`${row.sku ?? "sem-sku"}-${row.mlb ?? index}`}>
                <TableCell>
                  <div className="max-w-[28rem] truncate font-medium" title={row.title ?? undefined}>
                    {row.title ?? "Produto sem nome"}
                  </div>
                  <div className="text-muted-foreground text-xs">
                    SKU {row.sku ?? "não informado"} · {row.mlb ?? "MLB não informado"}
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums">{integer.format(row.visits)}</TableCell>
                <TableCell className="text-right tabular-nums">{integer.format(row.sales)}</TableCell>
                <TableCell className="text-right tabular-nums">{percentage(row.conversion)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {pageCount > 1 ? (
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {Array.from({ length: pageCount }, (_, index) => (
              <Button
                key={index}
                variant={page === index ? "default" : "outline"}
                size="sm"
                onClick={() => setPage(index)}
              >
                {index + 1}
              </Button>
            ))}
          </div>
        ) : null}
        {rows.length === 0 ? <p className="text-muted-foreground text-sm">Nenhum anúncio encontrado.</p> : null}
      </CardContent>
    </Card>
  );
}
export function PerformanceDashboard({ data, start, end }: { data: PerformanceDashboardData; start: string; end: string }) {
  const days = Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86_400_000) + 1;
  const summarize = (from: string, to: string) => {
    const rows = data.daily.filter((row) => row.date >= from && row.date <= to);
    const totals = rows.reduce((sum, row) => ({ visits: sum.visits + row.visits, sales: sum.sales + row.sales, units: sum.units + row.units, grossSales: sum.grossSales + row.grossSales }), { visits: 0, sales: 0, units: 0, grossSales: 0 });
    return { ...totals, start: from, end: to, conversion: totals.visits > 0 ? totals.sales / totals.visits : 0, daysWithData: new Set(rows.map((row) => row.date)).size };
  };
  const previousEnd = new Date(`${start}T12:00:00Z`);
  previousEnd.setUTCDate(previousEnd.getUTCDate() - 1);
  const previousStart = new Date(previousEnd);
  previousStart.setUTCDate(previousStart.getUTCDate() - days + 1);
  const legacySelected = summarize(start, end);
  const legacyPrevious = summarize(previousStart.toISOString().slice(0, 10), previousEnd.toISOString().slice(0, 10));
  const selected = data.coverage.selectedDays === undefined ? legacySelected : { ...(data.periods.last7 ?? { ...legacySelected, visits: 0, sales: 0, units: 0, grossSales: 0, conversion: 0 }), daysWithData: data.coverage.selectedDays };
  const previous = data.coverage.previousDays === undefined ? legacyPrevious : { ...(data.periods.previous7 ?? { ...legacyPrevious, visits: 0, sales: 0, units: 0, grossSales: 0, conversion: 0 }), daysWithData: data.coverage.previousDays };
  const latest = selected;
  const [ranking, setRanking] = useState<"visits" | "low-conversion" | "without-sales" | "no-visits">("visits");
  const rankings = {
    visits: { title: "Mais visitas", description: "Anúncios com maior exposição.", rows: data.topVisits },
    "low-conversion": { title: "Muitas visitas e baixa conversão", description: "Oportunidades para revisar preço, capa ou descrição.", rows: data.lowConversion },
    "without-sales": { title: "Visitas sem venda", description: "Anúncios que receberam tráfego, mas não converteram.", rows: data.visitsWithoutSales },
    "no-visits": { title: "Anúncios sem visitas", description: "Anúncios sem visitas no período, do menor para o maior.", rows: data.noVisits },
  };
  const selectedRanking = rankings[ranking];
  return (
    <div className="flex flex-col gap-5">
      <div>
        <h1 className="text-3xl font-semibold tracking-tight">Performance</h1>
        <p className="text-muted-foreground text-sm">Visitas, conversão e vendas de {date(start)} até {date(end)}.</p>
        <p className="text-muted-foreground text-sm">{selected.daysWithData} de {days} dias cobertos por relatórios. Todos os cartões e a lista abaixo usam este período.</p>
        {data.sources?.some(s => s.origin === "api") && <p className="text-muted-foreground text-xs">API: {data.sources.filter(s => s.origin === "api").map(s => s.start === s.end ? date(s.start) : `${date(s.start)} a ${date(s.end)}`).join(" · ")}. Dados consolidados sem divisão artificial por dia.</p>}
        {selected.daysWithData < days ? <p role="status" className="text-sm text-destructive">Dados parciais: faltam datas cobertas. Relatórios consolidados são usados somente quando cabem inteiros no período, sem sobreposição.</p> : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Visitas</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{selected.daysWithData ? integer.format(latest.visits) : "—"}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">{date(start)} até {date(end)}</CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Vendas</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{selected.daysWithData ? integer.format(latest.sales) : "—"}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Unidades</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{selected.daysWithData ? integer.format(latest.units) : "—"}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Conversão</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{selected.daysWithData ? percentage(latest.conversion) : "—"}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Faturamento bruto</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{selected.daysWithData ? currency.format(latest.grossSales) : "—"}</CardTitle>
          </CardHeader>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <PeriodCard title="Período selecionado" period={selected.daysWithData > 0 ? selected : null} />
        <PeriodCard title="Período anterior equivalente" period={previous.daysWithData > 0 ? previous : null} />
      </div>
      {previous.daysWithData < days ? <p className="text-muted-foreground text-sm">Comparação anterior parcial: {previous.daysWithData} de {days} dias cobertos.</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button variant={ranking === "visits" ? "default" : "outline"} onClick={() => setRanking("visits")}>Mais visitas</Button>
        <Button variant={ranking === "low-conversion" ? "default" : "outline"} onClick={() => setRanking("low-conversion")}>Muitas visitas e baixa conversão</Button>
        <Button variant={ranking === "without-sales" ? "default" : "outline"} onClick={() => setRanking("without-sales")}>Visitas sem venda</Button>
        <Button variant={ranking === "no-visits" ? "default" : "outline"} onClick={() => setRanking("no-visits")}>Anúncios sem visitas</Button>
      </div>
      <Ranking key={ranking} title={selectedRanking.title} description={selectedRanking.description} rows={selectedRanking.rows} />
    </div>
  );
}
