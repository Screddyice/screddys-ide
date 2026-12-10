// @effect-diagnostics nodeBuiltinImport:off -- Plays the browser against the real loopback listener.
import * as NodeCrypto from "node:crypto";
import * as NodeHttp from "node:http";
import { describe, expect, it, vi } from "vite-plus/test";

import { signInToSrcos } from "./srcosSignIn.ts";

const origin = "https://os.example.test";

/** A stand-in SRC OS: its metadata, client registration and a token endpoint that checks PKCE. */
function fakeSrcos() {
  const registered: unknown[] = [];
  let challenge = "";
  let redirectUri = "";
  const json = (body: unknown) => Response.json(body);
  const fetch = vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === `${origin}/.well-known/oauth-authorization-server`) {
      return json({
        issuer: origin,
        authorization_endpoint: `${origin}/oauth/authorize`,
        token_endpoint: `${origin}/oauth/token`,
        registration_endpoint: `${origin}/oauth/register`,
        code_challenge_methods_supported: ["S256"],
      });
    }
    if (url === `${origin}/oauth/register`) {
      registered.push(JSON.parse(String(init?.body)));
      return json({ client_id: "srcos_mcp_test" });
    }
    if (url === `${origin}/oauth/token`) {
      const form = new URLSearchParams(String(init?.body));
      const proof = NodeCrypto.createHash("sha256")
        .update(form.get("code_verifier") ?? "")
        .digest("base64url");
      if (
        form.get("code") !== "code-1" ||
        proof !== challenge ||
        form.get("redirect_uri") !== redirectUri
      ) {
        return new Response("{}", { status: 400 });
      }
      return json({ access_token: "srcos_at_1", refresh_token: "srcos_rt_1", expires_in: 3600 });
    }
    return new Response("{}", { status: 404 });
  });
  /** The browser: reads the authorize URL, then follows the redirect SRC OS would send. */
  const browser = (reply: (state: string) => Record<string, string>) => async (raw: string) => {
    const url = new URL(raw);
    challenge = url.searchParams.get("code_challenge") ?? "";
    redirectUri = url.searchParams.get("redirect_uri") ?? "";
    const back = new URL(redirectUri);
    back.search = new URLSearchParams(reply(url.searchParams.get("state") ?? "")).toString();
    NodeHttp.get(back, (response) => response.resume());
    return url;
  };
  return { fetch, registered, browser };
}

describe("signInToSrcos", () => {
  it("signs in with PKCE on a loopback redirect and registers Screddy once", async () => {
    const srcos = fakeSrcos();
    vi.stubGlobal("fetch", srcos.fetch);
    try {
      const opened: URL[] = [];
      const open = srcos.browser((state) => ({ code: "code-1", state }));
      const session = await signInToSrcos(
        origin,
        async (url) => opened.push(await open(url)),
        () => 1_000,
      );
      expect(session).toEqual({
        clientId: "srcos_mcp_test",
        tokenEndpoint: `${origin}/oauth/token`,
        resource: `${origin}/api/mcp`,
        accessToken: "srcos_at_1",
        refreshToken: "srcos_rt_1",
        expiresAt: 3_601_000,
      });
      expect(opened[0]?.searchParams.get("redirect_uri")).toMatch(
        /^http:\/\/127\.0\.0\.1:\d+\/callback$/,
      );
      expect(opened[0]?.searchParams.get("scope")).toBe("crm.read knowledge.read");
      expect(srcos.registered).toEqual([
        expect.objectContaining({ client_name: "Screddy IDE", token_endpoint_auth_method: "none" }),
      ]);
      // A known client is reused on the next sign-in, whatever port the listener gets.
      await signInToSrcos(origin, open, () => 1_000, "srcos_mcp_test");
      expect(srcos.registered).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("ignores a redirect with another state and waits for the real one", async () => {
    const srcos = fakeSrcos();
    vi.stubGlobal("fetch", srcos.fetch);
    try {
      const forged = srcos.browser(() => ({ code: "stolen", state: "forged" }));
      const real = srcos.browser((state) => ({ code: "code-1", state }));
      const session = await signInToSrcos(
        origin,
        async (url) => {
          await forged(url);
          await real(url);
        },
        () => 1_000,
      );
      expect(session.accessToken).toBe("srcos_at_1");
      const exchanges = srcos.fetch.mock.calls.filter(([url]) => String(url).endsWith("/token"));
      expect(exchanges).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
