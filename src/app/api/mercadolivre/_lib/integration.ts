import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

import { createClient as createSupabaseClient } from "@supabase/supabase-js";
import { type NextRequest, NextResponse } from "next/server";

import { createClient } from "@/lib/supabase/server";

const ORIGIN = "https://penkal-dashboard.vercel.app";
const API = "https://api.mercadolibre.com";
const COOKIE = "__Secure-penkal-meli-oauth";
const COOKIE_PATH = "/api/mercadolivre";
const LIFETIME_SECONDS = 600;

export type AccountSlot = "penkal" | "saopaulo";

function callbackUrl(slot: AccountSlot) {
  return `${ORIGIN}${COOKIE_PATH}/${slot === "penkal" ? "callback" : "callback-saopaulo"}`;
}

export function json(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
  });
}

function getEncryptionKey() {
  const value = process.env.MERCADO_LIVRE_ENCRYPTION_KEY;
  if (!value) return null;
  const key = Buffer.from(value, "base64");
  return key.length === 32 ? key : null;
}

export function getOAuthConfig() {
  const appId = process.env.MERCADO_LIVRE_APP_ID;
  const secret = process.env.MERCADO_LIVRE_CLIENT_SECRET;
  const encryptionKey = getEncryptionKey();
  if (!appId || !/^\d+$/.test(appId) || !secret || !encryptionKey || !getAdminClient()) return null;
  return { appId, secret, encryptionKey };
}

// Only server-side, never import this module into a client component.
export function getAdminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return null;
  return createSupabaseClient(url, key, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  });
}

export function encrypt(data: unknown, key: Buffer, purpose: string) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(purpose));
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(data), "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map((part) => part.toString("base64url")).join(".");
}

export function decrypt(value: string, key: Buffer, purpose: string): unknown {
  const [iv, tag, encrypted, extra] = value.split(".");
  if (!iv || !tag || !encrypted || extra) throw new Error("Invalid encrypted value");
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64url"));
  decipher.setAAD(Buffer.from(purpose));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return JSON.parse(
    Buffer.concat([decipher.update(Buffer.from(encrypted, "base64url")), decipher.final()]).toString("utf8"),
  );
}

type OAuthState = {
  state: string;
  verifier: string;
  owner: string;
  accountId: string;
  slot: AccountSlot;
  expires: number;
};

function isOAuthState(value: unknown): value is OAuthState {
  if (!value || typeof value !== "object") return false;
  const s = value as Partial<OAuthState>;
  return (
    typeof s.state === "string" &&
    typeof s.verifier === "string" &&
    typeof s.owner === "string" &&
    typeof s.accountId === "string" &&
    (s.slot === "penkal" || s.slot === "saopaulo") &&
    typeof s.expires === "number" &&
    s.expires > Date.now()
  );
}

function normalizedName(value: string) {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

export function belongsToSlot(name: string, slot: AccountSlot) {
  const normalized = normalizedName(name);
  return slot === "penkal"
    ? normalized === "penkal" || normalized === "conta1penkal"
    : normalized === "saopaulo" || normalized === "conta2saopaulo";
}

function clearOAuthCookie(response: NextResponse) {
  response.cookies.set(COOKIE, "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: COOKIE_PATH,
    maxAge: 0,
  });
  return response;
}

function redirect(url: URL) {
  const response = NextResponse.redirect(url);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}

export async function startOAuth(request: NextRequest) {
  const slot = request.nextUrl.searchParams.get("conta");
  if (slot !== "penkal" && slot !== "saopaulo") {
    return json({ error: "Informe conta=penkal ou conta=saopaulo." }, 400);
  }
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return json({ error: "Entre no Penkal Dashboard antes de autorizar a conta." }, 401);

  const config = getOAuthConfig();
  if (!config) return json({ error: "Integração aguardando configuração das credenciais." }, 503);
  // One account must match the requested slot, and it must belong to the authenticated owner.
  const { data: accounts, error } = await supabase
    .from("marketplace_accounts")
    .select("id,name")
    .eq("owner_user_id", user.id);
  if (error) return json({ error: "Não foi possível consultar as contas." }, 503);
  const matching = (accounts ?? []).filter((account) => belongsToSlot(account.name, slot));
  if (matching.length !== 1) return json({ error: "Conta do painel não identificada de forma inequívoca." }, 409);

  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const oauthState: OAuthState = {
    state,
    verifier,
    owner: user.id,
    accountId: matching[0].id,
    slot,
    expires: Date.now() + LIFETIME_SECONDS * 1000,
  };
  const authorizationUrl = new URL("https://auth.mercadolivre.com.br/authorization");
  authorizationUrl.search = new URLSearchParams({
    response_type: "code",
    client_id: config.appId,
    redirect_uri: callbackUrl(slot),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
    // Omitting scope requests the permissions already approved in DevCenter.
    // Business API calls remain read-only and manually triggered.
  }).toString();
  const response = redirect(authorizationUrl);
  response.cookies.set(COOKIE, encrypt(oauthState, config.encryptionKey, "oauth-state"), {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: COOKIE_PATH,
    maxAge: LIFETIME_SECONDS,
  });
  return response;
}

export async function finishOAuth(request: NextRequest, slot: AccountSlot) {
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");

  // Public health check / reviewer visit; never expose a secret or private account data.
  if (!code && !state && !request.nextUrl.searchParams.has("error")) {
    return json({
      endpoint: "mercadolivre-oauth",
      status: "disponivel",
      autorizacao: "requer fluxo iniciado no painel",
    });
  }
  if (request.nextUrl.searchParams.has("error")) {
    return clearOAuthCookie(json({ error: "Autorização não concluída. Inicie novamente pelo painel." }, 400));
  }
  const config = getOAuthConfig();
  if (!config) return json({ error: "Integração aguardando configuração das credenciais." }, 503);
  const cookie = request.cookies.get(COOKIE)?.value;
  if (!cookie || !code || !state || code.length > 2048 || state.length > 128) {
    return json({ error: "Solicitação OAuth inválida ou expirada." }, 400);
  }
  let decoded: unknown;
  try {
    decoded = decrypt(cookie, config.encryptionKey, "oauth-state");
  } catch {
    return clearOAuthCookie(json({ error: "Solicitação OAuth inválida ou expirada." }, 400));
  }
  if (!isOAuthState(decoded) || decoded.state !== state || decoded.slot !== slot) {
    return clearOAuthCookie(json({ error: "Solicitação OAuth inválida ou expirada." }, 400));
  }

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user || user.id !== decoded.owner) return clearOAuthCookie(json({ error: "Sessão do painel inválida." }, 401));
  const { data: account, error: accountError } = await supabase
    .from("marketplace_accounts")
    .select("id,name,mercado_livre_nickname")
    .eq("id", decoded.accountId)
    .eq("owner_user_id", user.id)
    .maybeSingle();
  if (accountError || !account || !belongsToSlot(account.name, slot)) {
    return clearOAuthCookie(json({ error: "Conta do painel não autorizada." }, 403));
  }

  try {
    const tokenResponse = await fetch(`${API}/oauth/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        client_id: config.appId,
        client_secret: config.secret,
        code,
        redirect_uri: callbackUrl(slot),
        code_verifier: decoded.verifier,
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
    if (!tokenResponse.ok) return clearOAuthCookie(json({ error: "Mercado Livre não concluiu a autorização." }, 502));
    const token: unknown = await tokenResponse.json();
    if (!token || typeof token !== "object") throw new Error("Invalid token response");
    const t = token as Record<string, unknown>;
    const sellerId = String(t.user_id ?? "");
    if (
      !/^\d+$/.test(sellerId) ||
      typeof t.access_token !== "string" ||
      typeof t.refresh_token !== "string" ||
      typeof t.expires_in !== "number" ||
      !Number.isFinite(t.expires_in) ||
      t.expires_in <= 0
    ) {
      throw new Error("Invalid token response");
    }
    const profileResponse = await fetch(`${API}/users/me`, {
      headers: { Authorization: `Bearer ${t.access_token}` },
      cache: "no-store",
      signal: AbortSignal.timeout(12000),
    });
    if (!profileResponse.ok) throw new Error("Invalid seller profile");
    const profile = (await profileResponse.json()) as { id?: number | string; nickname?: string };
    if (String(profile.id) !== sellerId || !profile.nickname) throw new Error("Invalid seller profile");
    if (
      account.mercado_livre_nickname &&
      account.mercado_livre_nickname.toLowerCase() !== profile.nickname.toLowerCase()
    ) {
      return clearOAuthCookie(
        json({ error: "A conta Mercado Livre não corresponde à conta selecionada no painel." }, 409),
      );
    }

    const admin = getAdminClient();
    if (!admin) throw new Error("Storage not configured");
    const tokenCiphertext = encrypt(
      {
        accessToken: t.access_token,
        refreshToken: t.refresh_token,
        scope: typeof t.scope === "string" ? t.scope : null,
      },
      config.encryptionKey,
      `meli-tokens:${account.id}:${sellerId}`,
    );
    // An insert or same-seller update only: a second seller cannot silently overwrite this account.
    const { error } = await admin.rpc("save_mercado_livre_connection", {
      p_account_id: account.id,
      p_owner_id: user.id,
      p_seller_id: sellerId,
      p_nickname: profile.nickname,
      p_token_ciphertext: tokenCiphertext,
      p_expires_at: new Date(Date.now() + t.expires_in * 1000).toISOString(),
    });
    if (error) {
      return clearOAuthCookie(
        json({ error: "Não foi possível vincular esta conta. Verifique o vínculo existente." }, 409),
      );
    }
    return clearOAuthCookie(redirect(new URL("/dashboard/integracao-mercadolivre?mercadolivre=conectado", ORIGIN)));
  } catch {
    // Never return upstream bodies, credentials, tokens or authorization codes.
    return clearOAuthCookie(
      json({ error: "Não foi possível concluir a integração. Tente novamente pelo painel." }, 502),
    );
  }
}
