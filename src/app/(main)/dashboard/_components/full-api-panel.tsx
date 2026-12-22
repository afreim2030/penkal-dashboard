"use client";
import { useMemo, useState } from "react";
import type { FullApiOverview } from "@/lib/mercadolivre/full-overview";

const integer = new Intl.NumberFormat("pt-BR");
const qty = (value: number | null) => value === null ? "—" : integer.format(value);
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" });

export function FullApiPanel({ data, recommendations = false }: { data: FullApiOverview; recommendations?: boolean }) {
  const [query, setQuery] = useState("");
  const [onlySuggested, setOnlySuggested] = useState(recommendations);
  const [page, setPage] = useState(0);
  const filtered = useMemo(() => data.rows.filter(row =>
    (!onlySuggested || (row.suggested ?? 0) > 0) &&
    [row.sku, row.name, ...row.inventories].join(" ").toLowerCase().includes(query.trim().toLowerCase())
  ), [data.rows, query, onlySuggested]);
  const s = data.summary;
  return (
    <section className="rounded-xl border bg-card p-4 flex flex-col gap-4">
      <div>
        <h2 className="text-xl font-semibold">{recommendations ? "Sugestão oficial do Mercado Livre" : "Estoque FULL — dados da API"}</h2>
        <p className="text-sm text-muted-foreground">Última sincronização válida: {dateTime.format(new Date(data.asOf))} · {s.inventories} inventários.</p>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {[
          ["Planejamento", qty(s.planning), s.planning_count],
          ["Estoque físico informado", qty(s.physical), s.physical_count],
          ["Aptas para venda", qty(s.available), s.physical_count],
          ["Não disponíveis", qty(s.unavailable), s.physical_count],
          ["Sugestão exata de envio", qty(s.suggested), s.recommendation_count],
        ].map(([label, value, count]) => (
          <div key={label} className="rounded-lg border p-3">
            <div className="text-xs text-muted-foreground">{label}</div>
            <div className="text-2xl font-semibold tabular-nums">{value}</div>
            <div className="text-xs text-muted-foreground">{count}/{s.inventories} inventários informados</div>
          </div>
        ))}
      </div>
      <p className="text-sm text-amber-700 dark:text-amber-400">
        Totais consideram apenas os valores retornados. Planejamento não equivale a estoque físico ou disponível.
        “—” significa informação ausente, inclusive quando somente parte dos inventários do SKU respondeu.
        {data.unresolved > 0 ? ` ${data.unresolved} produto(s) sem resposta na origem não foram contabilizados.` : ""}
        {" "}A recomendação é informativa; nenhum envio será feito automaticamente.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <input className="h-9 rounded-md border bg-background px-3 text-sm" placeholder="Buscar SKU, produto ou inventário" aria-label="Buscar estoque FULL" value={query} onChange={e => { setQuery(e.target.value); setPage(0); }} />
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={onlySuggested} onChange={e => { setOnlySuggested(e.target.checked); setPage(0); }} /> Somente com sugestão de envio</label>
        <span className="text-sm text-muted-foreground">{filtered.length} registros por SKU</span>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead><tr className="border-b text-muted-foreground text-left">
            {["SKU", "Produto", "Inventários", "Planejamento", "Físico", "Disponível", "Indisponível", "Sugestão ML"].map((h, i) => <th key={h} className={`p-2 font-medium whitespace-nowrap ${i >= 3 ? "text-right" : ""}`}>{h}</th>)}
          </tr></thead>
          <tbody>{filtered.slice(page * 50, page * 50 + 50).map(row =>
            <tr key={row.inventories.join(",")} className="border-b">
              <td className="p-2 font-medium">{row.sku ?? "—"}</td>
              <td className="p-2">{row.name}</td>
              <td className="p-2 text-xs max-w-44 break-words">{row.inventories.join(", ")}</td>
              {[row.planning, row.physical, row.available, row.unavailable, row.suggested].map((v,i) => <td key={i} className="p-2 text-right tabular-nums">{qty(v)}</td>)}
            </tr>
          )}</tbody>
        </table>
        {filtered.length === 0 ? <p className="p-4 text-center text-muted-foreground text-sm">Nenhum registro encontrado.</p> : null}
      </div>
      <div className="flex items-center justify-end gap-3 text-sm">
        <button className="rounded-md border px-3 py-1 disabled:opacity-50" disabled={page===0} onClick={() => setPage(p => p-1)}>Anterior</button>
        <span>{page+1} / {Math.max(1, Math.ceil(filtered.length/50))}</span>
        <button className="rounded-md border px-3 py-1 disabled:opacity-50" disabled={(page+1)*50>=filtered.length} onClick={() => setPage(p => p+1)}>Próxima</button>
      </div>
    </section>
  );
}
