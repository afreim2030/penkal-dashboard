import { redirect } from "next/navigation";

export default async function Page({ searchParams }: { searchParams: Promise<{ start?: string; end?: string }> }) {
  const params = await searchParams;
  const query = new URLSearchParams();
  if (typeof params.start === "string") query.set("start", params.start);
  if (typeof params.end === "string") query.set("end", params.end);
  redirect(`/dashboard/default${query.size ? `?${query}` : ""}`);
}
