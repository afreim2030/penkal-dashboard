import { AlertCircle } from "lucide-react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { AdsDashboard } from "./_components/ads-dashboard";
import { CampaignHistory } from "./_components/campaign-history";
import { loadAdsDashboard } from "./_lib/load-ads-dashboard";
import { loadCampaignHistory } from "./_lib/load-campaign-history";

export default async function Page({ searchParams }: { searchParams: Promise<{ start?: string; end?: string }> }) {
  const { start, end } = await searchParams;
  const selectedStart = /^\d{4}-\d{2}-\d{2}$/.test(start ?? "") ? start : undefined;
  const selectedEnd = /^\d{4}-\d{2}-\d{2}$/.test(end ?? "") ? end : undefined;
  try {
    const [data, history] = await Promise.all([loadAdsDashboard(selectedStart, selectedEnd), loadCampaignHistory()]);
    if (!data) return <Alert><AlertCircle /><AlertTitle>Dados insuficientes</AlertTitle><AlertDescription>Sincronize a publicidade do Mercado Livre na integração para montar este painel.</AlertDescription></Alert>;
    return <div className="flex flex-col gap-5"><AdsDashboard data={data} /><CampaignHistory data={history} /></div>;
  } catch (error) {
    return <Alert variant="destructive"><AlertCircle /><AlertTitle>Não foi possível carregar Publicidade</AlertTitle><AlertDescription>{error instanceof Error ? error.message : "Ocorreu um erro ao consultar os dados de publicidade."}</AlertDescription></Alert>;
  }
}
