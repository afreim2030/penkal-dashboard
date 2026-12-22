import {compare,type AdRow,type Group} from "./ads-diagnostic";
import {SyncError} from "./manual-reader";
type Campaign=Record<string,unknown>;
export type PublishRow={mlb:string;campaign_name:string;impressions:number;clicks:number;investment:number;revenue:number;direct_sales:number;indirect_sales:number};
export function prepareAdsPublication(groups:Group[],cursor:number,rows:AdRow[],campaigns:Campaign[]):PublishRow[]{
 if(cursor!==groups.length)throw new SyncError("Coleta de grupos incompleta.");
 const ids=new Set(groups.map(g=>g.id));if(ids.size!==groups.length)throw new SyncError("Grupos duplicados.");
 if(rows.some(r=>!ids.has(r.group)||r.metrics.units!==r.metrics.direct+r.metrics.indirect))throw new SyncError("Anúncio fora do plano ou unidades divergentes.");
 const report=compare(rows,[],campaigns,[]);
 if(report.duplicateKeys.length||report.campaignDifferences.length)throw new SyncError("Publicidade por MLB não confere com os totais por campanha. Nenhum dado novo foi publicado.");
 const names=new Map<string,string>();const nameIds=new Map<string,string[]>();
 for(const c of campaigns){const id=String(c.id),name=typeof c.name==="string"?c.name.trim():"";if(!name||names.has(id))throw new SyncError("Campanha sem identificação única.");names.set(id,name);nameIds.set(name,[...(nameIds.get(name)??[]),id]);}
 const out:PublishRow[]=[];const seen=new Set<string>();
 for(const r of rows){const m=r.metrics;if([m.impressions,m.clicks,m.cost,m.revenue,m.direct,m.indirect,m.units,m.directItems,m.indirectItems,m.items].every(x=>x===0))continue;const name=names.get(r.campaign);if(!name)throw new SyncError("Anúncio sem campanha reconciliada.");
  const campaign_name=(nameIds.get(name)?.length??0)>1?name+" ["+r.campaign+"]":name;
  const key=campaign_name+"|"+r.mlb;if(seen.has(key))throw new SyncError("Chave de anúncio/campanha repetida.");seen.add(key);
  out.push({mlb:r.mlb,campaign_name,impressions:m.impressions,clicks:m.clicks,investment:m.cost/100,revenue:m.revenue/100,direct_sales:m.direct,indirect_sales:m.indirect});
 }
 return out;
}
