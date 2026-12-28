import { randomUUID } from "node:crypto";
import type { NextRequest } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { belongsToSlot, getAdminClient, json, type AccountSlot } from "../_lib/integration";
import { ManualReader, SyncError, type Connection } from "../_lib/manual-reader";
import type { PromotionCampaign, PromotionOffer, PromotionRow, PromotionTarget } from "@/lib/mercadolivre/promotions";

export const runtime="nodejs";
export const maxDuration=120;
export const dynamic="force-dynamic";

const obj=(v:unknown):Record<string,unknown>=>{if(!v||typeof v!=="object"||Array.isArray(v))throw new SyncError("Formato de promoção não reconhecido.");return v as Record<string,unknown>;};
const txt=(v:unknown,max=250)=>typeof v==="string"&&v.trim()?v.trim().slice(0,max):null;
const num=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>=0?v:null;
function campaign(v:unknown):PromotionCampaign{
  const r=obj(v),type=txt(r.type,80),status=txt(r.status,40);
  if(!type||!status)throw new SyncError("Promoção sem tipo ou situação confirmada.");
  return {id:txt(r.id,150)??"",type,name:txt(r.name),status:status.toLowerCase(),start:txt(r.start_date,50),end:txt(r.finish_date??r.end_date,50)};
}
function offer(v:unknown,campaigns:PromotionCampaign[]):PromotionOffer{
  const r=obj(v),c=campaign(v),match=c.id?campaigns.find(x=>x.id===c.id&&x.type===c.type):undefined;
  return {...c,name:c.name??match?.name??null,start:c.start??match?.start??null,end:c.end??match?.end??null,price:num(r.total_price_for_boosted_offer??r.price),original:num(r.original_price),suggested:num(r.suggested_discounted_price),sellerPercent:num(r.seller_percentage),meliPercent:num(r.meli_percentage)};
}
function targets(snapshot:unknown,seller:string):PromotionTarget[]{
  if(!Array.isArray(snapshot)||snapshot.length===0)throw new SyncError("Sincronize o catálogo de produtos antes de consultar promoções.");
  const out:PromotionTarget[]=[];const seen=new Set<string>();
  for(const value of snapshot){
    const r=obj(value);if(String(r.seller_id)!==seller||typeof r.id!=="string"||!/^MLB\d{1,15}$/.test(r.id)||seen.has(r.id))throw new SyncError("Catálogo salvo incompatível com a conta.");
    seen.add(r.id);if(r.status!=="active")continue;
    const attrs=Array.isArray(r.sku_attributes)?r.sku_attributes.map(obj):[];
    out.push({mlb:r.id,sku:txt(r.seller_custom_field,100)??txt(attrs.find(a=>a.id==="SELLER_SKU")?.value_name,100),title:txt(r.title)??r.id});
  }
  return out.sort((a,b)=>a.mlb.localeCompare(b.mlb));
}
export async function POST(request:NextRequest){
  if(request.headers.get("origin")!=="https://penkal-dashboard.vercel.app"||!request.headers.get("content-type")?.startsWith("application/json"))return json({error:"Solicitação manual inválida."},403);
  let body:Record<string,unknown>;try{const raw=await request.text();if(raw.length>1024)throw new Error();body=obj(JSON.parse(raw));}catch{return json({error:"Solicitação inválida."},400);}
  if(body.slot!=="penkal"&&body.slot!=="saopaulo")return json({error:"Conta inválida."},400);
  const supabase=await createClient();
  const {data:{user}}=await supabase.auth.getUser();if(!user)return json({error:"Entre no Dashboard."},401);
  const {data:owned,error:accountError}=await supabase.from("marketplace_accounts").select("id,name").eq("owner_user_id",user.id);
  const accounts=(owned??[]).filter(a=>belongsToSlot(a.name,body.slot as AccountSlot));
  if(accountError||accounts.length!==1)return json({error:"Conta não identificada."},403);
  const account=accounts[0],admin=getAdminClient();if(!admin)return json({error:"Integração indisponível."},503);
  const table=()=>admin.from("mercado_livre_promotion_syncs");
  const [{data:connection,error:ce},{data:catalog,error:pe}]=await Promise.all([
    admin.from("mercado_livre_connections").select("account_id,seller_id,token_ciphertext,expires_at").eq("account_id",account.id).maybeSingle(),
    admin.from("mercado_livre_manual_syncs").select("last_success_at,snapshot").eq("account_id",account.id).eq("category","produtos").maybeSingle()
  ]);
  if(ce||pe||!connection||!catalog?.last_success_at)return json({error:"Autorize a conta e sincronize Produtos primeiro."},409);
  let list:PromotionTarget[];try{list=targets(catalog.snapshot,String(connection.seller_id));}catch(e){return json({error:e instanceof SyncError?e.message:"Catálogo inválido."},409);}
  const now=new Date().toISOString(),lease=randomUUID(),until=new Date(Date.now()+150000).toISOString();
  const initial={account_id:account.id,run_id:randomUUID(),catalog_at:catalog.last_success_at,targets:list};
  const {error:insertError}=await table().upsert(initial,{onConflict:"account_id",ignoreDuplicates:true});
  if(insertError)return json({error:"Não foi possível preparar o armazenamento de promoções."},503);
  const {data:prior,error:readError}=await table().select("*").eq("account_id",account.id).single();
  if(readError||!prior)return json({error:"Não foi possível ler o progresso de promoções."},503);
  if(body.retryUnknown===true&&(prior.catalog_at!==catalog.last_success_at||!prior.completed_at))return json({error:"O catálogo mudou ou a coleta ainda não terminou. Continue a sincronização de promoções."},409);
  const {data:claimed,error:claimError}=await table().update({lease_token:lease,lease_until:until}).eq("account_id",account.id).eq("run_id",prior.run_id).eq("updated_at",prior.updated_at).lt("lease_until",now).select("run_id").maybeSingle();
  if(claimError||!claimed)return json({error:"Já existe uma consulta de promoções em andamento. Aguarde."},409);
  let run=prior.run_id,started=prior.started_at,rows=(prior.rows??[]) as PromotionRow[],campaigns=prior.campaigns as PromotionCampaign[]|null,requests=Number(prior.requests??0),completed=prior.completed_at as string|null;
  const fresh=prior.catalog_at!==catalog.last_success_at||(Boolean(body.restart)&&Boolean(completed));
  if(fresh){run=randomUUID();started=now;rows=[];campaigns=null;requests=0;completed=null;}
  const reader=new ManualReader(connection as Connection);
  let failure:string|null=null;
  const retryUnknown=body.retryUnknown===true&&!fresh&&Boolean(completed);
  try{
    if(!completed||retryUnknown){
      await reader.authorize();
      if(campaigns===null)campaigns=(await reader.sellerPromotions()).map(campaign);
      // Sequential reads, checkpoint after a bounded batch; never infer no offer after a failed request.
      const begin=Date.now();
      const pending=retryUnknown?rows.flatMap((row,index)=>row.offers===null?[{target:list[index],index}]:[]).slice(0,35):list.slice(rows.length,rows.length+35).map((target,i)=>({target,index:rows.length+i}));
      let conflicts=0;
      for(const {target,index} of pending){
        if(Date.now()-begin>50000)break;
        let parsed:PromotionOffer[]|null=null,error:string|undefined;
        const read=async()=>(await reader.itemPromotions(target.mlb)).map(x=>offer(x,campaigns!));
        try{
          try{parsed=await read();}
          catch(e){
            if(!(e instanceof SyncError)||!e.message.includes("HTTP 409."))throw e;
            // A conflict can be temporary. Retry once, then preserve uncertainty.
            await new Promise(resolve=>setTimeout(resolve,750));
            parsed=await read();
          }
        }catch(e){
          if(e instanceof SyncError&&e.message.includes("HTTP 404."))error="Anúncio sem resposta (404).";
          else if(e instanceof SyncError&&e.message.includes("HTTP 409."))error="Promoções não confirmadas: conflito HTTP 409.";
          else throw e;
        }
        const row={...target,offers:parsed,checkedAt:new Date().toISOString(),...(error?{error}:{})};
        if(retryUnknown)rows[index]=row;else rows.push(row);
        conflicts=error?.includes("409")?conflicts+1:0;
        if(conflicts>=3&&index<list.length-1)throw new SyncError("Mercado Livre retornou conflitos (409) consecutivos. Progresso salvo; continue mais tarde.");
      }
      if(rows.length===list.length)completed=new Date().toISOString();
    }
  }catch(e){failure=e instanceof SyncError?e.message:"Falha inesperada ao consultar promoções.";}
  requests+=reader.calls;
  const updated=new Date().toISOString();
  const payload={run_id:run,catalog_at:catalog.last_success_at,started_at:started,updated_at:updated,completed_at:completed,targets:list,campaigns,rows,requests,error_message:failure,lease_until:"-infinity",lease_token:null,...(completed&&rows.every(r=>r.offers!==null)?{last_complete:{catalog_at:catalog.last_success_at,completed_at:completed,campaigns,rows}}:{})};
  const {data:saved,error:saveError}=await table().update(payload).eq("account_id",account.id).eq("lease_token",lease).select("run_id").maybeSingle();
  if(saveError||!saved)return json({error:"Não foi possível confirmar o armazenamento de promoções. Atualize o status."},503);
  const unknown=rows.filter(r=>r.offers===null).length;
  return json({ok:!failure,error:failure,done:rows.length,total:list.length,requests,unknown,complete:!!completed},failure?502:200);
}
