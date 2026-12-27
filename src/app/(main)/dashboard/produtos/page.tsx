import Link from "next/link";
import { AlertCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ProductsDashboard } from "./_components/products-dashboard";
import { loadProductsDashboard } from "./_lib/load-products-dashboard";
import { PromotionsDashboard,type PromotionPriority } from "./_components/promotions-dashboard";
import { createClient } from "@/lib/supabase/server";
import type { PromotionState } from "@/lib/mercadolivre/promotions";
import { loadAbcdeDashboard } from "../curva-abcde/_lib/load-abcde-dashboard";

export default async function ProductsPage({searchParams}:{searchParams:Promise<{tab?:string}>}) {
  const requested=(await searchParams).tab;
  const tab=requested==="promocoes"||requested==="cupons"?requested:"catalogo";
  const navigation=<nav className="mb-4 flex gap-2 border-b pb-2" aria-label="Produtos"><Link className={"rounded-md px-4 py-2 text-sm font-medium "+(tab==="catalogo"?"bg-primary text-primary-foreground":"bg-muted")} href="/dashboard/produtos">Catálogo consolidado</Link><Link className={"rounded-md px-4 py-2 text-sm font-medium "+(tab==="promocoes"?"bg-primary text-primary-foreground":"bg-muted")} href="/dashboard/produtos?tab=promocoes">Promoções</Link><Link className={"rounded-md px-4 py-2 text-sm font-medium "+(tab==="cupons"?"bg-primary text-primary-foreground":"bg-muted")} href="/dashboard/produtos?tab=cupons">Cupons</Link></nav>;
  try {
    if(tab!=="catalogo"){
      const supabase=await createClient();
      const {data:accountId,error:accountError}=await supabase.rpc("get_active_marketplace_account_id");
      if(accountError||!accountId)throw new Error("Não foi possível identificar a conta ativa.");
      const [{data:account,error:ae},{data:state,error:se},curve]=await Promise.all([
        supabase.from("marketplace_accounts").select("name").eq("id",accountId).single(),
        supabase.from("mercado_livre_promotion_syncs").select("run_id,catalog_at,started_at,updated_at,completed_at,targets,campaigns,rows,requests,error_message").eq("account_id",accountId).maybeSingle(),
        tab==="promocoes"?loadAbcdeDashboard().catch(()=>null):Promise.resolve(null)
      ]);
      if(ae||se||!account)throw new Error("Não foi possível consultar promoções salvas.");
      const slot=account.name.toLowerCase().includes("penkal")?"penkal":"saopaulo";
      const priority:PromotionPriority|null=curve?{start:curve.period?.start??curve.currentMonth,end:curve.period?.end??curve.currentMonth,coverage:curve.coverage??null,rows:curve.rows.flatMap(r=>r.mlb?[{mlb:r.mlb,curve:r.currentCurve,sales:r.currentSales,units:r.currentUnits,revenue:r.currentRevenue}]:[])}:null;
      return <>{navigation}<PromotionsDashboard key={String(accountId)+":"+tab} kind={tab==="cupons"?"coupon":"promotion"} slot={slot} state={state as PromotionState|null} priority={priority}/></>;
    }
    const data = await loadProductsDashboard();
    if (!data) return <>{navigation}<Alert><AlertCircle/><AlertTitle>Sem dados de produtos</AlertTitle><AlertDescription>Sincronize Produtos na Integração Mercado Livre.</AlertDescription></Alert></>;
    return <>{navigation}<ProductsDashboard data={data}/></>;
  } catch(error) {
    return <>{navigation}<Alert variant="destructive"><AlertCircle/><AlertTitle>Não foi possível carregar {tab==="promocoes"?"Promoções":tab==="cupons"?"Cupons":"Produtos"}</AlertTitle><AlertDescription>{error instanceof Error?error.message:"Ocorreu um erro ao consultar os dados."}</AlertDescription></Alert></>;
  }
}
