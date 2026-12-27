// Server only. Every Mercado Livre business request here is a GET initiated
// by an authenticated manual sync. The only POST is an OAuth token renewal.
import { decrypt, encrypt, getAdminClient, getOAuthConfig } from "./integration";
import {orderFinancialFields} from "./financial-operational";

export const CATEGORIES = ["vendas", "produtos", "publicidade", "full"] as const;
export type Category = (typeof CATEGORIES)[number];
export function isCategory(value: unknown): value is Category {
  return typeof value === "string" && CATEGORIES.some((cat) => cat === value);
}
type RecordData = Record<string, unknown>;
export type Connection = { account_id: string; seller_id: string; token_ciphertext: string; expires_at: string };
const API = "https://api.mercadolibre.com";
const MAX_CALLS = 180;
const MAX_RECORDS = 3000;
const BUDGET_MS = 90_000;
const MAX_BODY = 3_000_000;

export class SyncError extends Error {}
function obj(value: unknown): RecordData {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new SyncError("Resposta inesperada da API. Dados anteriores preservados.");
  return value as RecordData;
}
function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new SyncError("A API não retornou a lista esperada.");
  return value;
}
function id(value: unknown): string {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  if (typeof value === "string" && /^[a-zA-Z0-9_-]{1,100}$/.test(value)) return value;
  throw new SyncError("A API retornou um identificador inválido.");
}
function fields(value: unknown, keys: string[]): RecordData {
  const x = obj(value);
  return Object.fromEntries(keys.filter((k) => Object.hasOwn(x, k)).map((k) => [k,x[k]]));
}
function bounded(rows: unknown[]) {
  if (rows.length > MAX_RECORDS) throw new SyncError("Limite de 3.000 registros nesta execução. Nenhum resultado incompleto foi salvo.");
}
function saoPauloDay(day: Date) {
  const parts = new Intl.DateTimeFormat("en-CA", {timeZone:"America/Sao_Paulo",year:"numeric",month:"2-digit",day:"2-digit"}).formatToParts(day);
  const part = (key: string) => parts.find((p) => p.type === key)?.value ?? "";
  return part("year")+"-"+part("month")+"-"+part("day");
}
export function lastClosedDay() {
  return saoPauloDay(new Date(Date.now()-86400000));
}
function closedDate(value: string | undefined) {
  if(!value || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value+"T00:00:00Z")) ||
    new Date(value+"T00:00:00Z").toISOString().slice(0,10)!==value || value>lastClosedDay()) {
    throw new SyncError("Selecione uma data encerrada válida. O dia atual não pode ser coletado.");
  }
  return value;
}


const ERROR_CODES = new Set([
  "PA_UNAUTHORIZED_RESULT_FROM_POLICIES","FORBIDDEN","INVALID_SCOPE","INVALID_SCOPES","INVALID_TOKEN",
  "UNAUTHORIZED_CLIENT","UNAUTHORIZED_APPLICATION","UNAUTHORIZED","ACCESS_DENIED","NOT_AUTHORIZED",
  "POLICY_DENIED","INVALID_GRANT","INVALID_OPERATOR_USER_ID","IP_NOT_ALLOWED","BLOCKED_BY_POLICY"
]);
function resourceName(path:string) {
  if(path.startsWith("/seller-promotions/")) return "Promoções";
  if(path==="/orders/search") return "Vendas";
  if(path.startsWith("/shipments/")) return "Financeiro: custos de envio";
  if(path.startsWith("/orders/")) return "Financeiro: pedidos";
  if(path.startsWith("/billing/integration/")) return "Financeiro: faturamento";
  if(path==="/advertising/advertisers") return "Publicidade: anunciantes";
  if(path.startsWith("/advertising/")) return "Publicidade: campanhas";
  if(path.includes("/items/search")||path==="/items/bulk") return "Produtos";
  if(path.includes("/replenishment")) return "Estoque Full";
  if(path==="/oauth/token") return "Renovação do token";
  return "Recurso solicitado";
}
function knownScope(value:unknown) {
  if(typeof value!=="string") return "não informados";
  const scopes=value.toLowerCase().split(/\s+/);
  const names=["read","offline_access","write"].filter(scope=>scopes.includes(scope));
  return names.length?names.join(", "):"outros/não informados";
}
async function forbiddenCode(response:Response) {
  // Same response only; no extra API calls or raw error messages in logs/storage.
  const stream=response.body?.getReader();
  if(!stream)return null;
  const chunks:Uint8Array[]=[];
  let size=0;
  try {
    while(true) {
      const {done,value}=await stream.read();
      if(done)break;
      size+=value.length;
      if(size>8192){await stream.cancel();return null;}
      chunks.push(value);
    }
    const payload:unknown=JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if(!payload||typeof payload!=="object"||Array.isArray(payload))return null;
    const info=payload as Record<string,unknown>;
    for(const key of ["code","error"]) {
      const raw=info[key];
      if(typeof raw!=="string"||raw.length>80)continue;
      const normalized=raw.toUpperCase().replace(/ /g,"_");
      if(ERROR_CODES.has(normalized))return normalized;
    }
  }catch{return null;}
  return null;
}

// Only return fixed diagnostic labels, never arbitrary API error text.
async function fullBadRequest(response:Response) {
 const stream=response.body?.getReader();
 if(!stream)return "causa não informada";
 const chunks:Uint8Array[]=[];let size=0;
 try{
  while(true){const {done,value}=await stream.read();if(done)break;size+=value.length;if(size>8192){await stream.cancel();return "causa não informada";}chunks.push(value);}
  const payload=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const info=obj(payload);
  const hints=JSON.stringify([info.message,info.error,info.code,info.cause,info.details]).toLowerCase();
  const parameters=["limit","offset","country","seller_id","product_tags","shipping_urgency","header"].filter(k=>new RegExp("\\b"+k+"\\b").test(hints));
  const code=[info.error,info.code].find(v=>typeof v==="string"&&["invalid_request","bad_request","validation_error","invalid_parameter","invalid_params"].includes(v.toLowerCase()));
  return (typeof code==="string"?code.toLowerCase():"solicitação inválida")+(parameters.length?" · campos citados: "+parameters.join(", "):" · causa específica não informada");
 }catch{return "causa não informada";}
}

// Billing errors may contain order/buyer identifiers. Extract only known, fixed labels.
async function financialBadRequest(response:Response) {
 const stream=response.body?.getReader();
 if(!stream)return "motivo não informado";
 const chunks:Uint8Array[]=[];let size=0;
 try{
  while(true){const {done,value}=await stream.read();if(done)break;size+=value.length;if(size>16384){await stream.cancel();return "resposta de erro acima do limite";}chunks.push(value);}
  const payload=JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const info=obj(payload);
  const hints=JSON.stringify([info.message,info.error,info.code,info.type,info.cause,info.details]).toLowerCase();
  const fields=["order_ids","order_id","pack_id","seller_id","sort_by","order_by","document_type","limit","offset","group","site_id"].filter(k=>new RegExp("\\b"+k+"\\b").test(hints));
  const code=[info.type,info.error,info.code].find(v=>typeof v==="string"&&["bad_request","bad_request_error","invalid_request","validation_error","invalid_parameter","invalid_params","invalid_order_ids","invalid_order_id","invalid_seller_id","missing_parameter","missing_required_parameter","order_not_found","not_found","invalid_group","invalid_pack_id"].includes(v.toLowerCase()));
  const reasons=[
    [/missing|required|mandatory|must be provided|obrigat|required field|requerido|obligatorio/,"parâmetro obrigatório/ausente"],
    [/too many|maximum|max allowed|exceed|at most|limite|cantidad máxima/,"limite de quantidade"],
    [/format|parse|numeric|number|integer|comma|separat|malformed|formato/,"formato/identificador inválido"],
    [/not found|does not exist|no existe|não encontrado|not exist/,"registro não localizado"],
    [/seller|merchant|seller_id|user_id/,"identificação do vendedor"],
    [/permission|not allowed|forbidden|access denied|unauthorized|not authorized|permis/,"restrição de acesso"],
    [/date|period|fecha|período/,"data/período"],
    [/invalid|not valid|inválid|incorrect/,"parâmetro inválido"]
  ] as const;
  const labels=reasons.filter(([pattern])=>pattern.test(hints)).map(([,label])=>label);
  return [typeof code==="string"?code.toLowerCase():null,fields.length?"campos: "+fields.join(", "):null,labels.length?"indícios: "+labels.join("; "):null].filter(Boolean).join(" · ")||"motivo não reconhecido no retorno";
 }catch{return "motivo não informado";}
}

export type ReaderProgress={label:string;done?:number;total?:number;requests:number};
export class ManualReader {
  calls = 0;
  fullDiagnostic: {listed:number;unresolved:{up:string;reason:string}[];inventories:RecordData[];inventory_completed:boolean}|null=null;
  private deadline = Date.now()+BUDGET_MS;
  private token = "";
  private scopeSummary = "não informados";
  private advertisers: unknown[] | null = null;
  private progressState:Omit<ReaderProgress,"requests">={label:"Preparando consulta"};
  constructor(private connection: Connection, private onProgress?: (progress:ReaderProgress)=>void) {}
  progress(label:string,done?:number,total?:number){
    this.progressState={label,done,total};
    this.onProgress?.({...this.progressState,requests:this.calls});
  }
  private async request(path: string, params: Record<string,string>, version?: string, form?: URLSearchParams, fullMeta?: {status:number;missing:string[]}): Promise<unknown> {
    if (this.calls >= MAX_CALLS || Date.now() >= this.deadline) {
      throw new SyncError("Limite de tempo ou consultas atingido. Os dados anteriores foram preservados.");
    }
    this.calls++;
    this.onProgress?.({...this.progressState,requests:this.calls});
    const url = new URL(path, API);
    if (url.origin !== API) throw new SyncError("Recurso inválido.");
    url.search = new URLSearchParams(params).toString();
    // The billing API documents a literal comma-separated list. Only unescape validated digits/commas here.
    if(path.startsWith("/billing/integration/")&&/^\d+(,\d+)*$/.test(params.order_ids??"")){
      url.searchParams.delete("order_ids");
      url.search+=(url.search?"&":"?")+"order_ids="+params.order_ids;
    }
    const headers: Record<string,string> = {Accept:"application/json"};
    if (form) headers["Content-Type"]="application/x-www-form-urlencoded";
    else headers.Authorization="Bearer "+this.token;
    if (version) headers["api-version"]=version;
    if(/^\/shipments\/\d+\/(costs|items)$/.test(path))headers["x-format-new"]="true";
    let response: Response;
    try {
      response = await fetch(url, {method:form?"POST":"GET",headers,body:form,cache:"no-store",redirect:"error",
        signal:AbortSignal.timeout(Math.max(1,Math.min(12000,this.deadline-Date.now())))});
    } catch { throw new SyncError("Mercado Livre demorou a responder ou a conexão falhou."); }
    if (response.status === 429) {
      const retry=response.headers.get("Retry-After"),seconds=retry&&/^\d{1,7}$/.test(retry)?Number(retry):null;
      const delay=seconds===null?"":(" Aguarde pelo menos "+Math.ceil(seconds/60)+" minuto(s), conforme o retorno da API.");
      throw new SyncError("Limite de consultas do Mercado Livre (429)."+(delay||" Aguarde antes de tentar novamente."));
    }
    if (response.status === 401) throw new SyncError("Acesso expirado ou revogado (401). Autorize a conta novamente.");
    if (response.status === 403) {
      const code=await forbiddenCode(response);
      throw new SyncError(resourceName(path)+": acesso negado (403) pelo Mercado Livre. Código: "+(code??"não informado")+". Escopos básicos do token: "+this.scopeSummary+". Revise as permissões no DevCenter.");
    }
    if(response.status===400&&path.startsWith("/billing/integration/")) throw new SyncError("Financeiro: HTTP 400 ("+await financialBadRequest(response)+").");
    if(response.status===400&&path.includes("/replenishment")) throw new SyncError("Estoque Full: HTTP 400 ("+await fullBadRequest(response)+"). Confira o recurso e os parâmetros. Dados anteriores preservados.");
    const fullPartialAllowed=!!fullMeta&&!form&&/^\/marketplace\/fbm\/(?:sellers\/\d+\/user-products|user-products\/(?:MLBU|U)\d{1,10})\/replenishment$/.test(path);
    if(fullMeta){fullMeta.status=response.status;fullMeta.missing=(response.headers.get("X-Content-Missing")??"").split(",").map(s=>s.trim()).filter(Boolean);}
    if (!response.ok || (response.status === 206&&!fullPartialAllowed)) throw new SyncError("Mercado Livre retornou HTTP "+response.status+". Confira a disponibilidade do recurso.");
    // Bound response size as well as time and number of requests.
    let size = 0;
    const chunks: Uint8Array[] = [];
    const reader = response.body?.getReader();
    if (!reader) throw new SyncError("A API retornou uma resposta vazia.");
    try {
      while (true) {
        const {done,value}=await reader.read();
        if (done) break;
        size+=value.length;
        if(size>MAX_BODY) { await reader.cancel(); throw new SyncError("Resposta maior do que o limite de segurança."); }
        chunks.push(value);
      }
      return JSON.parse(Buffer.concat(chunks).toString("utf8"));
    } catch (e) {
      if (e instanceof SyncError) throw e;
      throw new SyncError("Não foi possível ler a resposta do Mercado Livre.");
    }
  }
  async authorize() {
    const config = getOAuthConfig();
    const admin = getAdminClient();
    if(!config || !admin) throw new SyncError("Credenciais da integração não configuradas.");
    const purpose = "meli-tokens:"+this.connection.account_id+":"+this.connection.seller_id;
    let decoded: RecordData;
    try { decoded = obj(decrypt(this.connection.token_ciphertext,config.encryptionKey,purpose)); }
    catch { throw new SyncError("Não foi possível ler a autorização. Conecte a conta novamente."); }
    if(typeof decoded.accessToken!=="string" || typeof decoded.refreshToken!=="string") {
      throw new SyncError("Autorização inválida. Conecte a conta novamente.");
    }
    this.scopeSummary=knownScope(decoded.scope);
    if(Date.parse(this.connection.expires_at)>Date.now()+60000) {
      this.token=decoded.accessToken; return;
    }
    const t = obj(await this.request("/oauth/token",{},undefined,new URLSearchParams({
      grant_type:"refresh_token",client_id:config.appId,client_secret:config.secret,refresh_token:decoded.refreshToken
    })));
    if(String(t.user_id)!==this.connection.seller_id || typeof t.access_token!=="string" ||
       typeof t.refresh_token!=="string" || typeof t.expires_in!=="number" || !Number.isFinite(t.expires_in) || t.expires_in<=0) {
      throw new SyncError("Não foi possível renovar a autorização. Conecte a conta novamente.");
    }
    const ciphertext = encrypt({accessToken:t.access_token,refreshToken:t.refresh_token,scope:typeof t.scope==="string"?t.scope:decoded.scope??null},config.encryptionKey,purpose);
    const {data,error}=await admin.from("mercado_livre_connections").update({
      token_ciphertext:ciphertext,expires_at:new Date(Date.now()+t.expires_in*1000).toISOString(),updated_at:new Date().toISOString()
    }).eq("account_id",this.connection.account_id).eq("seller_id",this.connection.seller_id).eq("token_ciphertext",this.connection.token_ciphertext).select("account_id").maybeSingle();
    if(error || !data) throw new SyncError("A autorização foi alterada durante a execução. Conecte novamente se necessário.");
    this.scopeSummary=knownScope(typeof t.scope==="string"?t.scope:decoded.scope);
    this.token=t.access_token;
  }
  private async page(path:string, params:Record<string,string>, key="results",version?:string):Promise<unknown[]> {
    let offset=0;
    let expectedTotal:number|undefined;
    const strict=path==="/orders/search";
    const rows:unknown[]=[];
    for(;;) {
      const p=obj(await this.request(path,{...params,limit:"50",offset:String(offset)},version));
      if(Array.isArray(p.warnings)&&p.warnings.length) throw new SyncError("O Mercado Livre informou dados parciais. Resultado anterior preservado.");
      const list=array(p[key]??(key==="results"?p.products:undefined));
      const paging=obj(p.paging);
      const total=paging.total;
      if(typeof total!=="number" || !Number.isSafeInteger(total) || total<0) throw new SyncError("Paginação inválida da API.");
      if(total>MAX_RECORDS) throw new SyncError("A consulta excede 3.000 registros. Nenhum resultado incompleto foi salvo.");
      if(strict) {
        expectedTotal??=total;
        // The response's display label describes its representation and is not
        // a reliable assertion of pagination completeness. Validate actual
        // counts/offsets and IDs instead. Mercado Livre marks normal pages as
        // partial when more orders remain; the full query must still match total.
        const reportedOffset=paging.offset;
        const normalizedOffset=typeof reportedOffset==="string"&&/^\d+$/.test(reportedOffset)?Number(reportedOffset):reportedOffset;
        const display=typeof p.display==="string"?p.display.trim().toLowerCase():"";
        const detail=" (offset "+offset+", retornados "+list.length+", total "+total+"). Nenhum resultado incompleto foi salvo.";
        if(["incomplete","truncated"].includes(display)) {
          throw new SyncError("Paginação de vendas: API declarou resultado truncado"+detail);
        }
        if(total!==expectedTotal) {
          throw new SyncError("Paginação de vendas: total mudou de "+expectedTotal+" para "+total+detail);
        }
        if(normalizedOffset!=null && normalizedOffset!==offset) {
          throw new SyncError("Paginação de vendas: offset retornado divergente"+detail);
        }
        if(offset+list.length>total || list.length>50) {
          throw new SyncError("Paginação de vendas: quantidade retornada excede o total ou limite"+detail);
        }
      }
      rows.push(...list); bounded(rows);
      if(strict)this.progress("Consultando pedidos",rows.length,total);
      if(offset+list.length>=total) return rows;
      if(!list.length) throw new SyncError("Paginação incompleta. Dados anteriores preservados.");
      offset+=list.length;
    }
  }
  async performanceCatalogIds(activeOnly=false) {
    const ids=new Set<string>();
    let cursor:string|undefined;
    let expected:number|undefined;
    for(;;) {
      const payload=await this.request("/users/"+this.connection.seller_id+"/items/search",{search_type:"scan",limit:"100",...(activeOnly?{status:"active"}:{}),...(cursor?{scroll_id:cursor}:{})});
      if(payload===null && cursor) break;
      const p=obj(payload);
      const pageTotal=obj(p.paging).total;
      if(typeof pageTotal==="number"&&Number.isSafeInteger(pageTotal)&&pageTotal>=0) {
        if(pageTotal>MAX_RECORDS) throw new SyncError("Catálogo acima do limite de 3.000 anúncios nesta versão.");
        expected??=pageTotal;
      }
      const results=p.results===null&&cursor?[]:array(p.results);
      if(!results.length) break;
      const before=ids.size;
      for(const value of results) ids.add(id(value));
      if(ids.size===before) throw new SyncError("Paginação repetida no catálogo; resultado não salvo.");
      if(ids.size>MAX_RECORDS) throw new SyncError("Catálogo acima do limite de 3.000 anúncios nesta versão.");
      this.progress("Localizando anúncios",ids.size,expected);
      cursor=typeof p.scroll_id==="string"?p.scroll_id:undefined;
      if(!cursor) {
        const total=obj(p.paging).total;
        if(typeof total!=="number" || ids.size<total) throw new SyncError("Paginação incompleta no catálogo.");
        break;
      }
    }
    if(expected!==undefined&&ids.size!==expected) throw new SyncError("O catálogo mudou ou a paginação não retornou todos os anúncios. Dados anteriores preservados.");
    return [...ids];
  }
  private async products() {
    this.progress("Localizando anúncios");
    const list=await this.performanceCatalogIds(), rows:RecordData[]=[];
    this.progress("Consultando dados dos anúncios",0,list.length);
    // Groups of 20: one batch request at a time to avoid bursts.
    const keys=["id","seller_id","title","status","price","currency_id","available_quantity","sold_quantity","seller_custom_field","inventory_id","user_product_id","last_updated","shipping","attributes","variations"];
    for(let i=0;i<list.length;i+=20) {
      const batch=list.slice(i,i+20);
      // Read full envelopes as in the already validated performance integration.
      const raw=array(await this.request("/items/bulk",{ids:batch.join(",")}));
      const seen=new Set<string>();
      for(const x of raw) {
        const item=obj(x);
        const code=item.status_code??item.code;
        const root=typeof item.id==="string"&&batch.includes(item.id)?item.id:"lote "+(Math.floor(i/20)+1);
        if(code!=null&&code!==200&&code!=="200"){
          const safe=typeof code==="number"&&Number.isInteger(code)&&code>=100&&code<=599||typeof code==="string"&&/^[1-5]\d{2}$/.test(code)?String(code):"inválido";
          throw new SyncError("Produtos ("+root+"): HTTP "+safe+". Catálogo anterior preservado.");
        }
        const b=obj(item.body), itemId=id(b.id);
        if(item.error!=null||b.error!=null||typeof b.title!=="string"||!b.title.trim()||typeof b.status!=="string"||!b.status.trim())throw new SyncError("Produtos ("+root+"): metadados incompletos. Catálogo anterior preservado.");
        if(!batch.includes(itemId) || String(b.seller_id)!==this.connection.seller_id || seen.has(itemId)||item.id!=null&&item.id!==itemId) throw new SyncError("Resposta de catálogo incompatível com a conta.");
        seen.add(itemId);
        const entry=fields(b,keys.filter(k=>!["attributes","shipping","variations"].includes(k)));
        entry.shipping=b.shipping?fields(b.shipping,["logistic_type","mode","free_shipping"]):null;
        entry.sku_attributes=Array.isArray(b.attributes)?b.attributes.map(obj).filter(a=>a.id==="SELLER_SKU").map(a=>fields(a,["id","value_name"])):[];
        entry.variations=Array.isArray(b.variations)?b.variations.map(v=>fields(v,["id","available_quantity","sold_quantity","seller_custom_field","inventory_id","user_product_id"])):[];
        rows.push(entry);
      }
      if(seen.size!==batch.length) throw new SyncError("Resposta de catálogo incompleta.");
      this.progress("Consultando dados dos anúncios",rows.length,list.length);
    }
    return rows;
  }
  async sellerPromotions() {
    const seller=id(this.connection.seller_id);
    return array(obj(await this.request("/seller-promotions/users/"+seller,{app_version:"v2"})).results);
  }
  async itemPromotions(mlb:string) {
    if(!/^MLB\d{1,15}$/.test(mlb))throw new SyncError("Identificador de anúncio inválido.");
    return array(await this.request("/seller-promotions/items/"+mlb,{app_version:"v2"}));
  }
  async performanceOrders(from:string,to:string) {
    closedDate(from); closedDate(to);
    if(from>to) throw new SyncError("Período inválido.");
    const seller=id(this.connection.seller_id);
      this.progress("Consultando pedidos");
      const out=await this.page("/orders/search",{seller,sort:"date_asc","order.date_closed.from":from+"T00:00:00.000-03:00","order.date_closed.to":to+"T23:59:59.999-03:00"});
      // The official report groups orders by confirmation date (date_closed).
      // Mercado Livre may round filter boundaries to hours. Validate the actual
      // local date after pagination so orders from adjacent days never enter.
      const seen=new Set<string>();
      const rows:RecordData[]=[];
      for(const v of out) {
        const order=obj(v), orderId=id(order.id);
        if(seen.has(orderId)) throw new SyncError("Pedido repetido na paginação de vendas. Resultado anterior preservado; tente novamente.");
        seen.add(orderId);
        const closed=order.date_closed;
        if(typeof closed!=="string" || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(closed) || !Number.isFinite(Date.parse(closed))) {
          throw new SyncError("A API retornou um pedido sem data de confirmação válida. Resultado anterior preservado.");
        }
        const actual=saoPauloDay(new Date(closed));
        if(actual<from||actual>to) continue;
        if(typeof order.status!=="string" || !order.status.trim()) throw new SyncError("Pedido sem status válido. Resultado anterior preservado.");
        const lines=array(order.order_items);
        if(!lines.length) throw new SyncError("Pedido sem itens. Resultado anterior preservado.");
        for(const value of lines){
          const line=obj(value), item=obj(line.item);
          id(item.id);
          if(typeof line.quantity!=="number" || !Number.isSafeInteger(line.quantity) || line.quantity<=0 ||
             typeof line.unit_price!=="number" || !Number.isFinite(line.unit_price) || line.unit_price<0) {
            throw new SyncError("Pedido sem quantidade ou preço válido. Resultado anterior preservado.");
          }
        }
        // Store order and pack identifiers, without buyer, address, contact
        // or payment details. pack_id may be null for orders without a pack.
        rows.push({...fields(order,["status","date_created","date_closed","date_last_updated","currency_id","total_amount","paid_amount"]),
          id:orderId,pack_id:order.pack_id==null?null:id(order.pack_id),...orderFinancialFields(order),
          order_items:array(order.order_items).map(v=>{
            const line=obj(v);
            return {...fields(line,["quantity","unit_price","sale_fee","currency_id"]),item:fields(line.item,["id","title","seller_custom_field","seller_sku","variation_id"])};
          })});
      }
    return rows;
  }
  async diagnosticFinancialOrder(orderId:string){
    if(!/^\d{1,20}$/.test(orderId))throw new SyncError("Pedido financeiro inválido.");
    return this.request("/orders/"+orderId,{});
  }
  async diagnosticShipmentCosts(shipmentId:string){
    if(!/^\d{1,20}$/.test(shipmentId))throw new SyncError("Envio inválido.");
    return this.request("/shipments/"+shipmentId+"/costs",{});
  }
  async financialShipmentItems(shipmentId:string){
    if(!/^\d{1,20}$/.test(shipmentId))throw new SyncError("Envio inválido.");
    return this.request("/shipments/"+shipmentId+"/items",{});
  }
  async diagnosticOrderDiscounts(orderId:string){
    if(!/^\d{1,20}$/.test(orderId))throw new SyncError("Pedido financeiro inválido.");
    return this.request("/orders/"+orderId+"/discounts",{});
  }
  async diagnosticFinancialPeriod(day:string,orderIds:string[],fromId="0") {
    closedDate(day);
    if(!orderIds.length||orderIds.length>30||new Set(orderIds).size!==orderIds.length||orderIds.some(v=>!/^\d{1,20}$/.test(v))) throw new SyncError("Amostra financeira inválida.");
    if(!/^\d{1,20}$/.test(fromId))throw new SyncError("Cursor financeiro inválido.");
    const key=day.slice(0,7)+"-01";
    return this.request("/billing/integration/periods/key/"+key+"/group/ML/details",{document_type:"BILL",order_ids:orderIds.join(","),limit:"150",from_id:fromId,sort_by:"ID",order_by:"ASC"});
  }
  async diagnosticAdsGet(path:string,params:Record<string,string>={}) {
    if(path==="/advertising/advertisers") return this.request(path,{product_id:"PADS"},"1");
    if(!/^\/advertising\/MLB\/(?:advertisers\/\d+\/product_ads\/ad_groups\/search|product_ads\/ad_groups\/\d+\/ads)$/.test(path)) throw new SyncError("Recurso de diagnóstico inválido.");
    return this.request(path,params,"2");
  }
  async performanceGet(path:string,params:Record<string,string>={}) {
    if(path!=="/items/visits"&&path!=="/items/bulk"&&!/^\/item\/MLB\d+\/performance$/.test(path)&&!/^\/items\/MLB\d+\/visits\/time_window$/.test(path)) throw new SyncError("Recurso de performance inválido.");
    return this.request(path,params);
  }
  private async fullStock(seller:string) {
    const path="/marketplace/fbm/sellers/"+seller+"/user-products/replenishment";
    const allowed=new Set(["product","sales","stock"]);
    const quantity=(v:unknown):v is number=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0;
    const limit=20;
    type Entry={row:RecordData;missing:Set<string>};
    // Collect the listing first, before any individual queries, to reduce drift
    // in the priority-sorted collection. Retry short/changing pages, and restart
    // once when membership changes; never accept gaps or duplicate user products.
    let entries:Entry[]|null=null;
    let lastIssue="",recoveryCalls=0;
    this.progress("Localizando produtos Full");
    let unresolved:{up:string;reason:string}[]=[];
    for(let pass=0;pass<2&&!entries;pass++){
      unresolved=[];
      const collected:Entry[]=[],seen=new Set<string>();
      let offset=0,expectedTotal:number|undefined;
      if(pass>0)this.progress("Revalidando lista de produtos Full");
      for(;;){
        let page:{list:unknown[];total:number;warnings:Map<string,Set<string>>;covered:string[];unresolved:{up:string;reason:string}[]}|null=null;
        // Smaller pages can recover a malformed boundary response without
        // skipping records. Every attempt uses exactly the same offset.
        const sizes=[limit,limit,10,5,1];
        for(let attempt=0;attempt<sizes.length;attempt++){
          const requestedLimit=sizes[attempt];
          const meta={status:0,missing:[] as string[]};
          const p=obj(await this.request(path,{country:"BR",limit:String(requestedLimit),offset:String(offset)},undefined,undefined,meta));
          if(String(p.seller_id)!==seller)throw new SyncError("Estoque Full: resposta de outra conta ou sem identificação.");
          const shape=(v:unknown)=>Array.isArray(v)?"lista("+v.length+")":v===null?"nulo":v===undefined?"ausente":typeof v;
          const paging=p.paging&&typeof p.paging==="object"&&!Array.isArray(p.paging)?p.paging as RecordData:null;
          const total=paging?.total;
          lastIssue="offset "+offset+", HTTP "+meta.status+", limit "+requestedLimit+", results "+shape(p.results)+", warnings "+shape(p.warnings)+", total "+(quantity(total)?total:"inválido")+", inicial "+(expectedTotal??"não definido");
          if(!quantity(total)||total>MAX_RECORDS||paging?.offset!==offset||paging?.limit!==requestedLimit)continue;
          // Absence of warnings on a successful 200 is equivalent to no
          // warnings; a 206 must always identify its missing content.
          const rawWarnings=meta.status===200&&p.warnings==null?[]:p.warnings;
          // Some implementations serialize an empty collection as null.
          // Accept that only when pagination independently proves it empty.
          const rawResults=p.results==null&&offset===total?[]:p.results;
          if(!Array.isArray(rawResults)||!Array.isArray(rawWarnings))continue;
          const list=[...rawResults];
          const pageIds=list.map(v=>id(obj(obj(v).identifiers).user_product_id));
          const validUp=(v:unknown):v is string=>typeof v==="string"&&/^(?:MLBU|U)\d{1,10}$/.test(v);
          if(pageIds.some(up=>!validUp(up)))throw new SyncError("Estoque Full: identificador inválido na página "+offset+".");
          const expected=Math.min(requestedLimit,Math.max(0,total-offset));
          const totalChanged=expectedTotal!==undefined&&total!==expectedTotal;
          const duplicate=(ids:string[])=>new Set(ids).size!==ids.length||ids.some(up=>seen.has(up));
          if(totalChanged||duplicate(pageIds)||offset>total||list.length>expected){lastIssue+=", total ou IDs divergentes";continue;}
          const warnings=new Map<string,Set<string>>(),recover=new Set<string>(),reported=new Set<string>();
          let malformed=false;
          for(const w of rawWarnings){
            if(!w||typeof w!=="object"||Array.isArray(w)){malformed=true;break;}
            const warning=w as RecordData;
            const nested=warning.identifiers&&typeof warning.identifiers==="object"&&!Array.isArray(warning.identifiers)?warning.identifiers as RecordData:null;
            const candidates=[warning.user_product_id,nested?.user_product_id,warning.product_id,warning.id].filter(validUp);
            const unique=[...new Set(candidates)],up=unique.length===1?unique[0]:null;
            const rawMissing=warning.content_missing;
            const missing=Array.isArray(rawMissing)?rawMissing:typeof rawMissing==="string"?rawMissing.split(",").map(m=>m.trim()).filter(Boolean):[];
            const safeCode=typeof warning.code==="string"&&/^[a-zA-Z0-9_-]{1,45}$/.test(warning.code)?warning.code:"ausente/inválido";
            const keys=["user_product_id","code","content_missing","error","message","status","cause","id","product_id","identifiers"].filter(k=>Object.hasOwn(warning,k)).join(",");
            if(!validUp(up)||reported.has(up)){
              lastIssue+=", aviso código "+safeCode+", campos "+keys+", UP "+(validUp(up)?"repetido":"ausente/inválido");
              malformed=true;break;
            }
            reported.add(up);
            if(pageIds.includes(up)&&warning.code==="partial_content"&&missing.length&&missing.every(m=>typeof m==="string"&&allowed.has(m))){
              warnings.set(up,new Set(missing as string[]));
            }else{
              // The real API may omit a whole member of results and return
              // only a warning for its UP. Recover that member by the official
              // single-product endpoint; never count the warning as stock.
              recover.add(up);
              lastIssue+=", UP "+up+", aviso "+safeCode;
            }
          }
          if(malformed||(meta.status===206)!==(reported.size>0))continue;
          const union=[...new Set([...pageIds,...reported])];
          if(duplicate(union)||union.length>expected||(union.length===0&&offset<total))continue;
          if(union.length<expected&&attempt===0)continue;
          // Warnings and results must identify enough unique products to
          // account for the page. Recover only the named missing members.
          const pending:{up:string;reason:string}[]=[];
          const defer=(up:string,reason:string)=>{
            const index=pageIds.indexOf(up);
            if(index>=0){list.splice(index,1);pageIds.splice(index,1);}
            warnings.delete(up);pending.push({up,reason});
          };
          for(const up of recover){
            // Keep individual recovery bounded. A missing/404 UP is not a zero
            // stock record; continue discovery and retain it as unresolved.
            if(recoveryCalls>=24){defer(up,"limite de recuperação individual");continue;}
            recoveryCalls++;
            const m={status:0,missing:[] as string[]};
            let item:RecordData;
            try {item=obj(await this.request("/marketplace/fbm/user-products/"+up+"/replenishment",{country:"BR"},undefined,undefined,m));}
            catch(e){
              if(e instanceof SyncError&&e.message.includes("HTTP 404.")){defer(up,"HTTP 404");continue;}
              throw new SyncError("Estoque Full: página "+offset+", UP "+up+" não recuperado individualmente. "+(e instanceof SyncError?e.message:"Falha na consulta.")+" Dados anteriores preservados.");
            }
            const identifiers=obj(item.identifiers);
            if(id(identifiers.user_product_id)!==up||!Object.hasOwn(identifiers,"inventory_id")||m.missing.includes("identifiers")||
              (m.status===206&&(!m.missing.length||m.missing.some(k=>!allowed.has(k))))){defer(up,"identificação parcial");continue;}
            const index=pageIds.indexOf(up);
            if(index>=0){list[index]=item;}
            else{list.push(item);pageIds.push(up);}
            if(m.status===206)warnings.set(up,new Set(m.missing));
            else warnings.delete(up);
          }
          if(list.length+pending.length!==union.length||duplicate([...pageIds,...pending.map(p=>p.up)]))throw new SyncError("Estoque Full: recuperação não confirmou os IDs da página "+offset+".");
          page={list,total,warnings,covered:union,unresolved:pending};break;
        }
        if(!page)break;
        expectedTotal??=page.total;
        for(const v of page.list){
          const row=obj(v),up=id(obj(row.identifiers).user_product_id);
          collected.push({row,missing:page.warnings.get(up)??new Set<string>()});
        }
        for(const up of page.covered)seen.add(up);
        unresolved.push(...page.unresolved);
        offset+=page.covered.length;
        this.progress(pass>0?"Revalidando lista de produtos Full":"Localizando produtos Full",offset,expectedTotal);
        if(offset===expectedTotal){
          if(seen.size!==expectedTotal)throw new SyncError("Estoque Full: total de identificadores divergente.");
          entries=collected;break;
        }
      }
    }
    if(!entries)throw new SyncError("Estoque Full: paginação inconsistente após nova tentativa ("+lastIssue+"). Estoque anterior preservado.");
    const rows:RecordData[]=[],inventories=new Set<string>();
    this.fullDiagnostic={listed:entries.length+unresolved.length,unresolved,inventories:entries.filter(({row})=>obj(row.identifiers).inventory_id!=null).map(({row,missing})=>{
      const ids=obj(row.identifiers);
      const total=!missing.has("stock")&&row.stock!=null&&quantity(obj(row.stock).total_stock)?obj(row.stock).total_stock:null;
      return {inventory_id:ids.inventory_id,user_product_id:ids.user_product_id,seller_sku:ids.seller_sku??null,planning_total:total,physical_total:null,available_quantity:null,not_available_quantity:null,missing_fields:[...missing,"inventory_stock"]};
    }),inventory_completed:false};
    const linked=entries.filter(({row})=>obj(row.identifiers).inventory_id!=null).length;
    this.progress("Conferindo inventários Full",0,linked);
    for(const entry of entries){
      let r=entry.row,missing=entry.missing;
      const identifiers=obj(r.identifiers),up=id(identifiers.user_product_id);
      if(!Object.hasOwn(identifiers,"inventory_id"))throw new SyncError("Estoque Full: inventário não identificado para "+up+".");
      if(identifiers.inventory_id===null){
        if(r.stock!=null&&!missing.has("stock"))throw new SyncError("Estoque Full: estoque sem inventário para "+up+".");
        continue;
      }
      const inventory=id(identifiers.inventory_id);
      if(inventories.has(inventory))throw new SyncError("Estoque Full: inventário duplicado "+inventory+".");
      inventories.add(inventory);
      // Optional product/sales fields need not trigger extra requests; retry
      // incomplete planning stock once, and keep absent fields explicitly null.
      if(missing.has("stock")||r.stock==null||!quantity(obj(r.stock).total_stock)){
        const m={status:0,missing:[] as string[]};
        const individual=obj(await this.request("/marketplace/fbm/user-products/"+up+"/replenishment",{country:"BR"},undefined,undefined,m));
        if(m.status===206&&(!m.missing.length||m.missing.some(k=>!allowed.has(k))))throw new SyncError("Estoque Full: resposta individual incompleta sem identificação segura para "+up+".");
        const ii=obj(individual.identifiers);
        if(id(ii.user_product_id)!==up||id(ii.inventory_id)!==inventory)throw new SyncError("Estoque Full: inventário divergente para "+up+".");
        const remain=new Set<string>();
        for(const key of allowed){
          if(!m.missing.includes(key)&&individual[key]!=null)r={...r,[key]:individual[key]};
          else if(missing.has(key)||r[key]==null)remain.add(key);
        }
        missing=remain;
      }
      const planningTotal=!missing.has("stock")&&r.stock!=null&&quantity(obj(r.stock).total_stock)?obj(r.stock).total_stock as number:null;
      if(planningTotal===null)missing.add("stock");
      // Physical inventory and planning stock have distinct meanings. Query
      // positive/unknown planning stock, and all zero-stock linked items in
      // small catalogs. Large historical zero-stock catalogs are not queried
      // individually merely to verify optional physical breakdowns.
      let inventoryStock:RecordData|null=null;
      if(planningTotal===null||planningTotal>0||linked<=60){
        let stock:RecordData|null=null;
        try { stock=obj(await this.request("/inventories/"+inventory+"/stock/fulfillment",{})); }
        catch(e){
          // A pending/never-received inventory may not exist in warehouse stock.
          // Keep verified planning data, but do not create a physical zero.
          if(planningTotal===null||!(e instanceof SyncError)||!e.message.includes("HTTP 404."))throw e;
          missing.add("inventory_stock");
        }
        if(stock){
          if(id(stock.inventory_id)!==inventory||!quantity(stock.total)||!quantity(stock.available_quantity)||!quantity(stock.not_available_quantity)||stock.total!==stock.available_quantity+stock.not_available_quantity)throw new SyncError("Estoque Full: quantidade de inventário inválida para "+up+". Nenhum estoque incompleto foi salvo.");
          inventoryStock=fields(stock,["inventory_id","total","available_quantity","not_available_quantity","not_available_detail","external_references"]);
        }
      }else missing.add("inventory_stock");
      for(const k of ["product","sales"])if(r[k]==null)missing.add(k);
      const result=fields(r,["identifiers","product","stock","sales","recommendation","eligibility_benefits"]);
      for(const k of missing)if(k!=="inventory_stock")result[k]=null;
      rows.push({...result,inventory_stock:inventoryStock,missing_fields:[...missing],stock_source:planningTotal===null?"inventory":"replenishment",
        planning_total:planningTotal,physical_total:inventoryStock?.total??null,available_quantity:inventoryStock?.available_quantity??null,
        not_available_quantity:inventoryStock?.not_available_quantity??null,
        // The documented planner total also includes transfers and recoverable
        // restricted stock, so its difference from available is NOT inbound.
        pending_inbound:null});
      const diagnosticIndex=this.fullDiagnostic.inventories.findIndex(v=>v.user_product_id===up);
      this.progress("Conferindo inventários Full",rows.length,linked);
      this.fullDiagnostic.inventories[diagnosticIndex]={inventory_id:inventory,user_product_id:up,seller_sku:identifiers.seller_sku??null,planning_total:planningTotal,physical_total:inventoryStock?.total??null,available_quantity:inventoryStock?.available_quantity??null,not_available_quantity:inventoryStock?.not_available_quantity??null,not_available_detail:inventoryStock?.not_available_detail??null,missing_fields:[...missing]};
    }
    this.progress("Conferindo inventários Full",rows.length,linked);
    this.fullDiagnostic.inventory_completed=true;
    // The owner reviewed this specific recurring inconsistency on the Penkal
    // account. Never treat a 404 as zero, and never waive any new UP or error.
    const known=(p:{up:string;reason:string})=>this.connection.account_id==="5ec7156d-4899-4e99-bd79-e9ff7056c522"&&seller==="1102986048"&&p.up==="MLBU2720696206"&&p.reason==="HTTP 404";
    if(unresolved.some(p=>!known(p)))throw new SyncError("Estoque Full: diagnóstico concluído — "+rows.length+" inventários identificados; "+unresolved.length+" produtos sem resposta individual. Resultado ainda não validado; estoque anterior preservado.");
    if(unresolved.length&&rows.length)rows[0]={...rows[0],full_known_unresolved:unresolved};
    return rows;
  }
  async collect(category:Category, day?:string) {
    const date=category==="vendas"||category==="publicidade"?closedDate(day):null;
    const seller=id(this.connection.seller_id);
    let rows:unknown[];
    if(category==="produtos") rows=await this.products();
    else if(category==="vendas") {
      rows=await this.performanceOrders(date!,date!);
    } else if(category==="publicidade") {
      if(this.advertisers===null) this.advertisers=array(obj(await this.request("/advertising/advertisers",{product_id:"PADS"},"1")).advertisers);
      const list=this.advertisers;
      rows=[];
      for(const a of list) {
        const advertiser=obj(a);
        if(advertiser.site_id!=="MLB") continue;
        const advertiserId=id(advertiser.advertiser_id);
        const campaigns=await this.page("/advertising/MLB/advertisers/"+advertiserId+"/product_ads/campaigns/search",{
          date_from:date!,date_to:date!,metrics:"clicks,prints,cost,cpc,ctr,acos,roas,units_quantity,total_amount"
        },"results","2");
        for(const c of campaigns) rows.push({advertiser_id:advertiserId,...fields(c,["id","name","status","channel","daily_budget","budget","currency_id","acos_target","metrics"])});
        bounded(rows);
      }
    } else {
      rows=await this.fullStock(seller);
    }
    bounded(rows);
    if(JSON.stringify(rows).length>2_500_000) throw new SyncError("Resultado excede o limite de armazenamento por execução.");
    return {rows,from:date,to:date};
  }
}

