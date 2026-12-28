import {compare,type AdRow,type Group,type Metrics} from "./ads-diagnostic";
import {SyncError} from "./manual-reader";
type Campaign=Record<string,unknown>;
export type PublishRow={mlb:string;campaign_name:string;impressions:number;clicks:number;investment:number;revenue:number;direct_sales:number;indirect_sales:number};
// Mercado Livre can return a detached group (campaign_id=0) whose individual
// ads retain an obsolete campaign ID. Recover only a single, uniquely proven
// allocation: the full group metrics must match, and the one residual campaign
// must reconcile exactly on every campaign metric after the allocation.
// Keep the original run.groups and run.rows untouched for audit.
const groupKeys=["impressions","clicks","cost","revenue","direct","indirect","units","directItems","indirectItems","items"] as const;
// Explicit zero-activity rows do not carry attribution, even when returned
// with an obsolete campaign ID in an otherwise valid group.
function hasActivity(row:AdRow){return groupKeys.some(k=>row.metrics[k]!==0);}
function matchesSummary(rows:AdRow[],summary:Metrics){
 return groupKeys.every(k=>Number.isSafeInteger(summary[k])&&summary[k]>=0&&rows.every(r=>Number.isSafeInteger(r.metrics[k])&&r.metrics[k]>=0)&&rows.reduce((sum,r)=>sum+r.metrics[k],0)===summary[k]);
}
function reconcileDetached(groups:Group[],rows:AdRow[],campaigns:Campaign[],report:ReturnType<typeof compare>):AdRow[]|null{
 const known=new Set(campaigns.map(c=>String(c.id)));
 const differences=report.campaignDifferences;
 if(differences.length!==2)return null;
 const orphan=differences.filter(d=>!known.has(d.id));
 const target=differences.filter(d=>known.has(d.id));
 if(orphan.length!==1||target.length!==1||orphan[0].id==="0")return null;
 const sourceId=orphan[0].id,targetId=target[0].id;
 const detached=rows.filter(r=>r.campaign===sourceId&&hasActivity(r));
 if(!detached.length)return null;
 for(const groupId of new Set(detached.map(r=>r.group))){
  const g=groups.find(g=>g.id===groupId),entries=rows.filter(r=>r.group===groupId);
  if(!g||g.campaign!=="0"||g.zeroConfirmed===true||!g.summary||entries.some(r=>hasActivity(r)&&r.campaign!==sourceId)||!matchesSummary(entries,g.summary))return null;
 }
 const corrected=rows.filter(hasActivity).map(r=>r.campaign===sourceId?{...r,campaign:targetId}:r);
 const checked=compare(corrected,[],campaigns,[]);
 if(checked.duplicateKeys.length||checked.campaignDifferences.length)return null;
 return corrected;
}
export function prepareAdsPublication(groups:Group[],cursor:number,rows:AdRow[],campaigns:Campaign[]):PublishRow[]{
 if(cursor!==groups.length)throw new SyncError("Coleta de grupos incompleta.");
 const ids=new Set(groups.map(g=>g.id));if(ids.size!==groups.length)throw new SyncError("Grupos duplicados.");
 if(rows.some(r=>!ids.has(r.group)||r.metrics.units!==r.metrics.direct+r.metrics.indirect))throw new SyncError("Anúncio fora do plano ou unidades divergentes.");
 const report=compare(rows,[],campaigns,[]);
 const fail=()=>new SyncError("Publicidade por MLB não confere com os totais por campanha. Nenhum dado novo foi publicado.");
 if(report.duplicateKeys.length)throw fail();
 const reconciled=report.campaignDifferences.length?reconcileDetached(groups,rows,campaigns,report):rows;
 if(!reconciled)throw fail();
 const names=new Map<string,string>();const nameIds=new Map<string,string[]>();
 for(const c of campaigns){const id=String(c.id),name=typeof c.name==="string"?c.name.trim():"";if(!name||names.has(id))throw new SyncError("Campanha sem identificação única.");names.set(id,name);nameIds.set(name,[...(nameIds.get(name)??[]),id]);}
 const out:PublishRow[]=[];const seen=new Set<string>();
 for(const r of reconciled){const m=r.metrics;if([m.impressions,m.clicks,m.cost,m.revenue,m.direct,m.indirect,m.units,m.directItems,m.indirectItems,m.items].every(x=>x===0))continue;const name=names.get(r.campaign);if(!name)throw new SyncError("Anúncio sem campanha reconciliada.");
  const campaign_name=(nameIds.get(name)?.length??0)>1?name+" ["+r.campaign+"]":name;
  const key=campaign_name+"|"+r.mlb;if(seen.has(key))throw new SyncError("Chave de anúncio/campanha repetida.");seen.add(key);
  out.push({mlb:r.mlb,campaign_name,impressions:m.impressions,clicks:m.clicks,investment:m.cost/100,revenue:m.revenue/100,direct_sales:m.direct,indirect_sales:m.indirect});
 }
 return out;
}

