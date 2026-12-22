"use client";

import { useMemo, useState } from "react";

import { ArrowDownUp, Info } from "lucide-react";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

import type { AdsDashboardData, AdsRankRow } from "../_lib/load-ads-dashboard";

const integer = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });
const currency = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const percent = new Intl.NumberFormat("pt-BR", { style: "percent", maximumFractionDigits: 1 });
const decimal = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 2, minimumFractionDigits: 2 });

function formatDate(value: string | null | undefined) {
  if (!value) return "—";
  const [year, month, day] = value.slice(0, 10).split("-");
  return `${day}/${month}/${year}`;
}

function optionalPercent(value: number | null) {
  return value === null ? "—" : percent.format(value);
}

function optionalDecimal(value: number | null) {
  return value === null ? "—" : decimal.format(value);
}

function ListingDiagnosis({ row }: { row: AdsRankRow }) {
  const ctr = row.impressions > 0 ? row.clicks / row.impressions : 0;
  const conversion = row.clicks > 0 ? row.sales / row.clicks : 0;
  const lowCtr = row.impressions >= 500 && ctr < 0.005;
  const lowConversion = row.clicks >= 10 && conversion < 0.02;
  if (!lowCtr && !lowConversion) return <span className="text-muted-foreground">—</span>;
  return (
    <div className="flex flex-wrap justify-end gap-1">
      {lowCtr ? <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">Baixo CTR</span> : null}
      {lowConversion ? <span className="rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-800">Baixa conversão</span> : null}
    </div>
  );
}

type CampaignSort = "campaignName" | "investment" | "revenue" | "clicks" | "sales" | "acos" | "roas";
type ListingSort = "mlb" | "title" | "status" | "impressions" | "clicks" | "investment" | "revenue" | "sales" | "acos";

function SortHeader<T extends string>({
  label,
  value,
  active,
  direction,
  onChange,
}: {
  label: string;
  value: T;
  active: T;
  direction: "asc" | "desc";
  onChange: (value: T) => void;
}) {
  return (
    <TableHead className="text-right">
      <button className="inline-flex items-center gap-1 font-medium hover:text-foreground" onClick={() => onChange(value)}>
        {label}
        <ArrowDownUp className={active === value ? "size-3 text-foreground" : "size-3"} />
      </button>
    </TableHead>
  );
}

export function AdsDashboard({ data }: { data: AdsDashboardData }) {
  const [campaignSort, setCampaignSort] = useState<CampaignSort>("investment");
  const [campaignDirection, setCampaignDirection] = useState<"asc" | "desc">("desc");
  const [listingSort, setListingSort] = useState<ListingSort>("investment");
  const [listingDirection, setListingDirection] = useState<"asc" | "desc">("desc");
  const [onlyWithoutSales, setOnlyWithoutSales] = useState(false);
  const changeCampaignSort = (next: CampaignSort) => {
    if (next === campaignSort) setCampaignDirection((current) => (current === "desc" ? "asc" : "desc"));
    else {
      setCampaignSort(next);
      setCampaignDirection("desc");
    }
  };
  const changeListingSort = (next: ListingSort) => {
    if (next === listingSort) setListingDirection((current) => (current === "desc" ? "asc" : "desc"));
    else {
      setListingSort(next);
      setListingDirection("desc");
    }
  };
  const campaigns = useMemo(
    () => [...data.campaigns].sort((left, right) => {
      const leftValue = left[campaignSort] ?? (typeof left[campaignSort] === "string" ? "" : -1);
      const rightValue = right[campaignSort] ?? (typeof right[campaignSort] === "string" ? "" : -1);
      const comparison = typeof leftValue === "string" && typeof rightValue === "string" ? leftValue.localeCompare(rightValue, "pt-BR") : Number(leftValue) - Number(rightValue);
      return campaignDirection === "desc" ? -comparison : comparison;
    }),
    [campaignDirection, campaignSort, data.campaigns],
  );
  const listingsWithoutSales = useMemo(
    () => data.listings.filter((listing) => listing.investment > 0 && listing.sales === 0),
    [data.listings],
  );
  const investmentWithoutSales = useMemo(
    () => listingsWithoutSales.reduce((total, listing) => total + listing.investment, 0),
    [listingsWithoutSales],
  );
  const listings = useMemo(
    () => [...(onlyWithoutSales ? listingsWithoutSales : data.listings)].sort((left, right) => {
      const leftValue = left[listingSort] ?? (typeof left[listingSort] === "string" ? "" : -1);
      const rightValue = right[listingSort] ?? (typeof right[listingSort] === "string" ? "" : -1);
      const comparison = typeof leftValue === "string" && typeof rightValue === "string" ? leftValue.localeCompare(rightValue, "pt-BR") : Number(leftValue) - Number(rightValue);
      return listingDirection === "desc" ? -comparison : comparison;
    }),
    [data.listings, listingDirection, listingSort, listingsWithoutSales, onlyWithoutSales],
  );
  const coverage = data.coverage;
  const apiDays = coverage?.apiDays ?? 0;
  const sheetDays = coverage?.sheetDays ?? 0;
  const detailDays = coverage?.detailDays ?? 0;
  const mlbDays = sheetDays + detailDays;
  const missingDays = coverage ? coverage.requestedDays - apiDays - mlbDays : 0;
  if (!data.period) {
    return (
      <div className="flex flex-col gap-5">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Publicidade</h1>
          <p className="text-muted-foreground text-sm">
            Investimento, alcance, cliques, vendas, ACOS e ROAS do Mercado Livre.
          </p>
        </div>
        <Alert>
          <Info />
          <AlertTitle>Nenhum dado de publicidade disponível</AlertTitle>
          <AlertDescription>
            A estrutura do painel está pronta. Quando os dados de campanhas forem sincronizados ou importados, os indicadores aparecerão
            aqui sem misturar publicidade com vendas orgânicas.
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-3xl font-semibold tracking-tight">Publicidade</h1>
          <p className="text-muted-foreground text-sm">
            Período selecionado: {formatDate(data.period.start)} até {formatDate(data.period.end)}.
          </p>
        </div>
        <form action="/dashboard/publicidade" className="flex flex-wrap items-end gap-2">
          <label className="grid gap-1 text-xs text-muted-foreground">De
            <input name="start" type="date" defaultValue={data.period.start.slice(0, 10)} className="h-9 rounded-md border bg-background px-2 text-sm text-foreground" />
          </label>
          <label className="grid gap-1 text-xs text-muted-foreground">Até
            <input name="end" type="date" defaultValue={data.period.end.slice(0, 10)} className="h-9 rounded-md border bg-background px-2 text-sm text-foreground" />
          </label>
          <button type="submit" className="h-9 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground">Aplicar</button>
          <a href="/dashboard/publicidade" className="h-9 rounded-md bg-muted px-3 py-2 text-sm font-medium">Último relatório</a>
        </form>
      </div>

      {coverage && (apiDays > 0 || detailDays > 0 || missingDays > 0) ? (
        <Alert>
          <Info />
          <AlertTitle>Fontes e cobertura do período</AlertTitle>
          <AlertDescription>
            {sheetDays} dia(s) de planilha · {detailDays} dia(s) da API por MLB · {apiDays} dia(s) somente por campanha · {missingDays} dia(s) sem dados.
            {apiDays > 0 ? " Os dias somente por campanha não possuem detalhamento por anúncio; os rankings abrangem planilhas e dias sincronizados por MLB." : ""}
            {missingDays > 0 ? " Os totais são parciais." : ""}
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Investimento</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{currency.format(data.summary.investment)}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">
            {integer.format(data.summary.campaigns)} campanhas
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Receita atribuída</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{currency.format(data.summary.revenue)}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">
            {data.summary.salesComplete === false
              ? `${integer.format(data.summary.apiUnits ?? 0)} unidades atribuídas (API)${mlbDays > 0 ? ` · ${integer.format(data.summary.sales)} unidades (por MLB)` : ""}`
              : `${integer.format(data.summary.sales)} vendas atribuídas`}
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>ACOS</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{optionalPercent(data.summary.acos)}</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">Investimento ÷ receita atribuída</CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>ROAS</CardDescription>
            <CardTitle className="text-2xl tabular-nums">{optionalDecimal(data.summary.roas)}x</CardTitle>
          </CardHeader>
          <CardContent className="text-muted-foreground text-xs">Receita atribuída ÷ investimento</CardContent>
        </Card>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Impressões</CardDescription>
            <CardTitle className="text-xl tabular-nums">{integer.format(data.summary.impressions)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>Cliques</CardDescription>
            <CardTitle className="text-xl tabular-nums">{integer.format(data.summary.clicks)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>CTR</CardDescription>
            <CardTitle className="text-xl tabular-nums">{percent.format(data.summary.ctr)}</CardTitle>
          </CardHeader>
        </Card>
        <Card>
          <CardHeader className="pb-2">
            <CardDescription>CPC médio</CardDescription>
            <CardTitle className="text-xl tabular-nums">{currency.format(data.summary.cpc)}</CardTitle>
          </CardHeader>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>Campanhas</CardTitle>
          <CardDescription>Ordenadas pelo investimento do período selecionado.</CardDescription>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortHeader label="Campanha" value="campaignName" active={campaignSort} direction={campaignDirection} onChange={changeCampaignSort} />
                <SortHeader label="Investimento" value="investment" active={campaignSort} direction={campaignDirection} onChange={changeCampaignSort} />
                <SortHeader label="Receita" value="revenue" active={campaignSort} direction={campaignDirection} onChange={changeCampaignSort} />
                <SortHeader label="Cliques" value="clicks" active={campaignSort} direction={campaignDirection} onChange={changeCampaignSort} />
                <SortHeader label={apiDays > 0 ? "Unidades (por MLB)" : "Vendas"} value="sales" active={campaignSort} direction={campaignDirection} onChange={changeCampaignSort} />
                {apiDays > 0 ? <TableHead className="text-right">Unidades (API)</TableHead> : null}
                <SortHeader label="ACOS" value="acos" active={campaignSort} direction={campaignDirection} onChange={changeCampaignSort} />
                <SortHeader label="ROAS" value="roas" active={campaignSort} direction={campaignDirection} onChange={changeCampaignSort} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {campaigns.map((row) => (
                <TableRow key={row.campaignName}>
                  <TableCell className="font-medium">{row.campaignName}</TableCell>
                  <TableCell className="text-right tabular-nums">{currency.format(row.investment)}</TableCell>
                  <TableCell className="text-right tabular-nums">{currency.format(row.revenue)}</TableCell>
                  <TableCell className="text-right tabular-nums">{integer.format(row.clicks)}</TableCell>
                  <TableCell className="text-right tabular-nums">{row.salesComplete === false && mlbDays === 0 ? "—" : integer.format(row.sales)}</TableCell>
                  {apiDays > 0 ? <TableCell className="text-right tabular-nums">{row.salesComplete === false ? integer.format(row.apiUnits ?? 0) : "—"}</TableCell> : null}
                  <TableCell className="text-right tabular-nums">{optionalPercent(row.acos)}</TableCell>
                  <TableCell className="text-right tabular-nums">
                    {optionalDecimal(row.roas)}
                    {row.roas === null ? "" : "x"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <CardTitle>{onlyWithoutSales ? "Anúncios com gasto e sem vendas" : "Anúncios com maior investimento"}</CardTitle>
              <CardDescription>
                {onlyWithoutSales
                  ? `${integer.format(listingsWithoutSales.length)} anúncios sem vendas · gasto total ${currency.format(investmentWithoutSales)}`
                  : "Consolidado pelo MLB dentro do mesmo período de publicidade."}
                {" "}Status do anúncio conforme o cadastro mais recente. {apiDays > 0 ? `Detalhamento disponível em ${mlbDays} dia(s).` : ""}
              </CardDescription>
            </div>
            <button
              type="button"
              onClick={() => setOnlyWithoutSales((current) => !current)}
              className={`rounded-md px-3 py-2 text-sm font-medium ${onlyWithoutSales ? "bg-primary text-primary-foreground" : "bg-muted"}`}
            >
              Sem vendas · {currency.format(investmentWithoutSales)}
            </button>
          </div>
        </CardHeader>
        <CardContent className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <SortHeader label="MLB" value="mlb" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <SortHeader label="Produto" value="title" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <SortHeader label="Status" value="status" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <SortHeader label="Impressões" value="impressions" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <SortHeader label="Cliques" value="clicks" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <SortHeader label="Investimento" value="investment" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <SortHeader label="Receita" value="revenue" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <SortHeader label="Vendas" value="sales" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <SortHeader label="ACOS" value="acos" active={listingSort} direction={listingDirection} onChange={changeListingSort} />
                <TableHead className="text-right">Diagnóstico</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {listings.length === 0 ? (
                <TableRow><TableCell colSpan={10} className="py-8 text-center text-muted-foreground">{apiDays > 0 && mlbDays === 0 ? "Detalhamento por MLB ainda não sincronizado para este período." : onlyWithoutSales ? "Nenhum anúncio com gasto e sem vendas nos dados disponíveis." : "Nenhum anúncio disponível nos dados deste período."}</TableCell></TableRow>
              ) : listings.map((row, index) => (
                <TableRow key={`${row.mlb ?? "sem-mlb"}-${index}`}>
                  <TableCell className="font-medium">{row.mlb ?? "—"}</TableCell>
                  <TableCell className="max-w-[480px] truncate" title={row.title}>
                    {row.title ?? "Anúncio não vinculado"}
                  </TableCell>
                  <TableCell className="text-right">
                    <Badge variant={row.status === "Ativo" ? "default" : "outline"}>
                      {row.status?.trim() || "Não informado"}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{integer.format(row.impressions)}</TableCell>
                  <TableCell className="text-right tabular-nums">{integer.format(row.clicks)}</TableCell>
                  <TableCell className="text-right tabular-nums">{currency.format(row.investment)}</TableCell>
                  <TableCell className="text-right tabular-nums">{currency.format(row.revenue)}</TableCell>
                  <TableCell className="text-right tabular-nums">{integer.format(row.sales)}</TableCell>
                  <TableCell className="text-right tabular-nums">{optionalPercent(row.acos)}</TableCell>
                  <TableCell className="text-right"><ListingDiagnosis row={row} /></TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
