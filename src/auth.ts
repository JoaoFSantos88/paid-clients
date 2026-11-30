import { createRemoteJWKSet, jwtVerify } from "jose";
import type { Env } from "./env";

let jwks: ReturnType<typeof createRemoteJWKSet> | null = null;
let jwksDomain = "";

function isLocal(request: Request): boolean {
  const host = new URL(request.url).hostname;
  return host === "localhost" || host === "127.0.0.1";
}

export async function authorise(request: Request, env: Env): Promise<string | null> {
  if (env.DEV_AUTH_BYPASS === "1" && isLocal(request)) return env.OWNER_EMAIL;
  if (!env.ACCESS_AUD || !env.ACCESS_TEAM_DOMAIN) return null;
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return null;
  if (jwks === null || jwksDomain !== env.ACCESS_TEAM_DOMAIN) {
    jwks = createRemoteJWKSet(new URL(`https://${env.ACCESS_TEAM_DOMAIN}/cdn-cgi/access/certs`));
    jwksDomain = env.ACCESS_TEAM_DOMAIN;
  }
  try {
    const { payload } = await jwtVerify(token, jwks, {
      issuer: `https://${env.ACCESS_TEAM_DOMAIN}`,
      audience: env.ACCESS_AUD,
    });
    return typeof payload.email === "string" ? payload.email : "access-user";
  } catch {
    return null;
  }
}
