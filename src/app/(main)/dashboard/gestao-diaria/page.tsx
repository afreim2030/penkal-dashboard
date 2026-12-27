import { createClient } from "@/lib/supabase/server";
import { DailySkill } from "./_components/daily-skill";

export default async function Page(){
 const supabase=await createClient();
 const {data:accountId,error}=await supabase.rpc("get_active_marketplace_account_id");
 if(error||!accountId)return <p role="alert">Não foi possível identificar a conta ativa.</p>;
 const {data:account,error:accountError}=await supabase.from("marketplace_accounts").select("name").eq("id",accountId).single();
 if(accountError||!account)return <p role="alert">Não foi possível identificar a conta ativa.</p>;
 return <DailySkill key={String(accountId)} accountId={String(accountId)} accountName={account.name}/>;
}
