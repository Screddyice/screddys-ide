// @effect-diagnostics nodeBuiltinImport:off -- A one-shot loopback listener receives the browser's sign-in redirect.
// @effect-diagnostics globalFetch:off -- Called from the plain-Promise connector readers, like srcos.ts.
// @effect-diagnostics globalTimers:off -- The sign-in deadline runs inside a Node HTTP listener, outside any fiber.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeHttp from "node:http";
import { obj, str } from "./sources.ts";

/** What the desktop feed reads: open tasks, the Mission Control note and lessons. */
const scope = "crm.read knowledge.read";
const signInTimeoutMs = 5 * 60_000;

export interface SrcosSession {
  readonly clientId: string;
  readonly tokenEndpoint: string;
  readonly resource: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly expiresAt: number;
}

const base64url = (bytes: Buffer) => bytes.toString("base64url");

async function postJson(url: string, body: unknown) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("SRC OS refused the request");
  return obj(await response.json());
}

async function postForm(url: string, fields: Record<string, string>) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    body: new URLSearchParams(fields).toString(),
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) {
    throw response.status === 400 || response.status === 401
      ? new Error(srcosSignInRefused)
      : new Error("SRC OS could not answer the sign-in");
  }
  return obj(await response.json());
}

/** SRC OS turned the grant down: the sign-in is spent or revoked, not just unreachable. */
export const srcosSignInRefused = "SRC OS refused the sign-in";

function session(
  token: Record<string, unknown>,
  fixed: Pick<SrcosSession, "clientId" | "tokenEndpoint" | "resource">,
  now: number,
): SrcosSession {
  const accessToken = str(token.access_token);
  const refreshToken = str(token.refresh_token);
  const lifetime = Number(token.expires_in);
  if (!accessToken || !refreshToken || !Number.isFinite(lifetime) || lifetime <= 0) {
    throw new Error("SRC OS returned an incomplete sign-in");
  }
  return { ...fixed, accessToken, refreshToken, expiresAt: now + lifetime * 1000 };
}

/** The server's sign-in endpoints, accepted only on the origin that was configured. */
async function endpoints(origin: string) {
  const response = await fetch(origin + "/.well-known/oauth-authorization-server", {
    headers: { Accept: "application/json" },
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("SRC OS has no sign-in");
  const meta = obj(await response.json());
  const sameOrigin = (value: unknown) => {
    try {
      const url = new URL(str(value));
      return url.protocol === "https:" && url.origin === origin ? url.toString() : "";
    } catch {
      return "";
    }
  };
  const authorize = sameOrigin(meta.authorization_endpoint);
  const token = sameOrigin(meta.token_endpoint);
  const register = sameOrigin(meta.registration_endpoint);
  const methods = Array.isArray(meta.code_challenge_methods_supported)
    ? meta.code_challenge_methods_supported
    : [];
  if (meta.issuer !== origin || !authorize || !token || !register || !methods.includes("S256")) {
    throw new Error("SRC OS sign-in is not available");
  }
  return { authorize, token, register };
}

/** Waits for the browser's redirect carrying this sign-in's state, ignoring any other request. */
function listen(state: string) {
  const server = NodeHttp.createServer();
  let fail: (error: unknown) => void = () => {};
  // Stays attached for the listener's life, so a late server error ends the sign-in instead of the app.
  server.on("error", (error) => fail(error));
  const ready = new Promise<number>((resolve, reject) => {
    fail = reject;
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address === "object") resolve(address.port);
      else reject(new Error("Could not open the sign-in listener"));
    });
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const redirect = new Promise<URLSearchParams>((resolve, reject) => {
    void ready.then(() => (fail = reject), reject);
    timer = setTimeout(() => reject(new Error("The sign-in timed out")), signInTimeoutMs);
    server.on("request", (request, response) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      if (
        request.method !== "GET" ||
        url.pathname !== "/callback" ||
        url.searchParams.get("state") !== state
      ) {
        response.writeHead(404).end();
        return;
      }
      response
        .writeHead(200, { "Content-Type": "text/html; charset=utf-8" })
        .end("<p>Signed in to SRC OS. You can close this tab and go back to Screddy.</p>");
      clearTimeout(timer);
      resolve(url.searchParams);
    });
  });
  // A sign-in that fails before the redirect never awaits it; that is not an unhandled rejection.
  redirect.catch(() => {});
  return {
    ready,
    redirect,
    close: () => {
      clearTimeout(timer);
      server.close();
    },
  };
}

/**
 * Signs in to SRC OS in the browser: OAuth authorization code with PKCE, redirected to a loopback
 * address. SRC OS lets a loopback client use any port, so a client registered once is reused.
 */
export async function signInToSrcos(
  origin: string,
  openUrl: (url: string) => Promise<unknown>,
  now: () => number,
  knownClientId?: string,
): Promise<SrcosSession> {
  const { authorize, token, register } = await endpoints(origin);
  const state = base64url(NodeCrypto.randomBytes(16));
  const listener = listen(state);
  try {
    const redirectUri = `http://127.0.0.1:${await listener.ready}/callback`;
    const clientId =
      knownClientId ||
      str(
        (
          await postJson(register, {
            client_name: "Screddy IDE",
            redirect_uris: [redirectUri],
            grant_types: ["authorization_code", "refresh_token"],
            response_types: ["code"],
            token_endpoint_auth_method: "none",
            scope,
          })
        ).client_id,
      );
    if (!clientId) throw new Error("SRC OS did not register Screddy");
    const verifier = base64url(NodeCrypto.randomBytes(32));
    const resource = origin + "/api/mcp";
    const url = new URL(authorize);
    url.search = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      code_challenge: base64url(NodeCrypto.createHash("sha256").update(verifier).digest()),
      code_challenge_method: "S256",
      state,
      scope,
      resource,
    }).toString();
    await openUrl(url.toString());
    const reply = await listener.redirect;
    const code = reply.get("code");
    if (!code) throw new Error("The sign-in was not finished");
    const tokens = await postForm(token, {
      grant_type: "authorization_code",
      code,
      redirect_uri: redirectUri,
      client_id: clientId,
      code_verifier: verifier,
      resource,
    });
    return session(tokens, { clientId, tokenEndpoint: token, resource }, now());
  } finally {
    listener.close();
  }
}

/** A new access token. SRC OS replaces the refresh token on every use, so save the result. */
export async function refreshSrcos(current: SrcosSession, now: number): Promise<SrcosSession> {
  const tokens = await postForm(current.tokenEndpoint, {
    grant_type: "refresh_token",
    refresh_token: current.refreshToken,
    client_id: current.clientId,
    resource: current.resource,
  });
  return session(tokens, current, now);
}

export function parseSrcosSession(value: unknown): SrcosSession | null {
  const raw = obj(value);
  const expiresAt = Number(raw.expiresAt);
  const fields = {
    clientId: str(raw.clientId),
    tokenEndpoint: str(raw.tokenEndpoint),
    resource: str(raw.resource),
    accessToken: str(raw.accessToken),
    refreshToken: str(raw.refreshToken),
  };
  return Object.values(fields).every(Boolean) && Number.isFinite(expiresAt)
    ? { ...fields, expiresAt }
    : null;
}

/** Saves the sign-in where only the current user can read it, as srcos.ts requires. */
export async function writeSrcosSignIn(file: string, origin: string, oauth: SrcosSession) {
  const staging = `${file}.${process.pid}.tmp`;
  try {
    await NodeFSP.writeFile(staging, `${JSON.stringify({ origin, oauth }, null, 2)}\n`, {
      mode: 0o600,
    });
    await NodeFSP.rename(staging, file);
  } catch (error) {
    await NodeFSP.rm(staging, { force: true }).catch(() => {});
    throw error;
  }
}
