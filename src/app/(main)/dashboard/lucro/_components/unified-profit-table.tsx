"use client";
import {useMemo,useState} from "react";
import {ArrowDownUp} from "lucide-react";
import {Table,TableBody,TableCell,TableHead,TableHeader,TableRow} from "@/components/ui/table";
import type {ProfitRow} from "../_lib/consolidate-profit";
const money=new Intl.NumberFormat("pt-BR",{style:"currency",currency:"BRL"});
const percent=new Intl.NumberFormat("pt-BR",{style:"percent",minimumFractionDigits:1,maximumFractionDigits:1});
const fmt=(n:number|null)=>n===null?"—":money.format(n);
const columns=[["sku","SKU"],["name","Produto"],["units","Unidades"],["revenue","Faturamento"],["productCosts","Custo"],["fees","Tarifas"],["shippingCosts","Fretes"],["adjustments","Ajustes históricos"],["refunds","Reembolso API (não descontado)"],["couponCosts","Cupons"],["adsInvestment","Ads"],["afterAds","Lucro após Ads"],["margin","Margem"]] as const;
type SortKey=typeof columns[number][0];
const margin=(row:ProfitRow)=>row.afterAds===null||row.revenue<=0?null:row.afterAds/row.revenue;
export default function UnifiedProfitTable({rows,adsBySkuComplete,salesComplete}:{rows:ProfitRow[];adsBySkuComplete:boolean;salesComplete:boolean}){
 const [sort,setSort]=useState<SortKey>("afterAds"),[asc,setAsc]=useState(true),[filter,setFilter]=useState("all"),[search,setSearch]=useState("");
 const visible=useMemo(()=>{
  const q=search.trim().toLocaleLowerCase("pt-BR");
  return rows.filter(r=>(filter==="all"||filter==="missing"&&r.missingCost||filter==="ads"&&r.adsOnly||filter==="pending"&&r.afterAds===null)&&(!q||(r.sku+" "+r.name).toLocaleLowerCase("pt-BR").includes(q))).sort((a,b)=>{
   const x=sort==="margin"?margin(a):a[sort],y=sort==="margin"?margin(b):b[sort];
   if(x===null)return y===null?0:1;if(y===null)return -1;
   const cmp=typeof x==="string"?x.localeCompare(String(y),"pt-BR",{numeric:true}):Number(x)-Number(y);
   return asc?cmp:-cmp;
  });
 },[rows,filter,search,sort,asc]);
 function changeSort(next:SortKey){if(next===sort)setAsc(v=>!v);else{setSort(next);setAsc(next==="sku"||next==="name"||next==="afterAds");}}
 return <div className="space-y-3">
  <div className="flex flex-wrap items-center gap-2 text-sm">
   <input aria-label="Buscar SKU ou produto" placeholder="Buscar SKU ou produto" value={search} onChange={e=>setSearch(e.target.value)} className="rounded-md border bg-background px-3 py-2"/>
   <select aria-label="Filtrar resultado" value={filter} onChange={e=>setFilter(e.target.value)} className="rounded-md border bg-background px-3 py-2"><option value="all">Todos os SKUs</option><option value="missing">Sem custo cadastrado</option><option value="ads">Com Ads e sem venda registrada</option><option value="pending">Lucro pendente</option></select>
   <span className="text-muted-foreground text-xs">{visible.length} de {rows.length} SKUs</span>
  </div>
  <div className="overflow-x-auto"><Table><TableHeader><TableRow>{columns.map(([key,label])=><TableHead key={key} className={key==="sku"||key==="name"?"":"text-right whitespace-nowrap"}><button type="button" className="inline-flex items-center gap-1" onClick={()=>changeSort(key)}>{label}<ArrowDownUp className={sort===key?"size-3 text-foreground":"size-3"}/></button></TableHead>)}<TableHead>Situação</TableHead></TableRow></TableHeader><TableBody>
   {visible.length===0?<TableRow><TableCell colSpan={14} className="py-8 text-center text-muted-foreground">Nenhum SKU neste filtro.</TableCell></TableRow>:visible.map(row=><TableRow key={row.key}>
    <TableCell className="font-medium">{row.sku}</TableCell><TableCell className="max-w-72 truncate" title={row.name}>{row.name}</TableCell><TableCell className="text-right tabular-nums">{row.units.toLocaleString("pt-BR")}</TableCell>
    <TableCell className="text-right whitespace-nowrap">{fmt(row.revenue)}</TableCell><TableCell className="text-right whitespace-nowrap">{row.missingCost?<span className="text-amber-700 dark:text-amber-400">Sem custo</span>:fmt(row.productCosts)}</TableCell>
    {[row.fees,row.shippingCosts,row.adjustments,row.refunds,row.couponCosts,row.adsInvestment].map((value,i)=><TableCell key={i} className="text-right whitespace-nowrap tabular-nums">{fmt(value)}{i===5&&!adsBySkuComplete&&value!==null?<span className="text-xs text-muted-foreground"> (parcial)</span>:null}</TableCell>)}
    <TableCell className={"text-right font-semibold whitespace-nowrap "+(row.afterAds===null?"text-muted-foreground":row.afterAds<0?"text-red-600":"text-emerald-600")}>{fmt(row.afterAds)}</TableCell><TableCell className="text-right whitespace-nowrap">{margin(row)===null?"—":percent.format(margin(row)!)}</TableCell>
    <TableCell className="text-xs whitespace-nowrap">{row.missingCost?"Cadastrar custo":row.pendingFinancial?"Financeiro pendente":row.adsOnly?(salesComplete?"Ads sem vendas":"Sem venda registrada"):row.afterAds===null?"Cobertura pendente":"Calculado"}</TableCell>
   </TableRow>)}
  </TableBody></Table></div>
 </div>;
}
