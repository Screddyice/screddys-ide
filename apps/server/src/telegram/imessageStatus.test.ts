import { describe, expect, it } from "vite-plus/test";

import { summarizeImessageConfig } from "./imessageStatus.ts";

describe("summarizeImessageConfig", () => {
  it("keeps only loopback URLs, counts and switches, never the password or handles", () => {
    const summary = summarizeImessageConfig({
      blueBubblesUrl: "http://127.0.0.1:1234",
      blueBubblesPasswordFile: "secrets/bluebubbles-password",
      webhookToken: "secret-token",
      allowedSenders: ["+15551234567", "me@example.com"],
      botHandle: "bot@example.com",
      operator: true,
      autopilot: true,
    });
    expect(summary).toEqual({
      blueBubblesUrl: "http://127.0.0.1:1234",
      bridgeUrl: "http://127.0.0.1:4319",
      allowedSenders: 2,
      operator: true,
      autopilot: true,
      proactive: false,
    });
    expect(JSON.stringify(summary)).not.toMatch(/secret|example\.com|5551234567/);
  });

  it("does not probe a non-loopback BlueBubbles URL and honours the bridge's own port", () => {
    expect(
      summarizeImessageConfig({
        blueBubblesUrl: "https://bluebubbles.example.com",
        listenHost: "::1",
        listenPort: 5000,
      }),
    ).toMatchObject({ blueBubblesUrl: null, bridgeUrl: "http://[::1]:5000" });
  });
});
