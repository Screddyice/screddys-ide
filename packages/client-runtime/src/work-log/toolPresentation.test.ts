import { describe, expect, it } from "@effect/vitest";

import { extractToolActivityPresentation } from "./toolPresentation.ts";

describe("extractToolActivityPresentation", () => {
  it("recovers computer-use presentation for retained calls without result metadata", () => {
    const item = {
      type: "dynamic_tool",
      toolName: "js",
      input: { code: "await sky.get_app_state(app);" },
    };
    expect(extractToolActivityPresentation(item)).toEqual({
      toolSurface: "computer",
      toolSource: { key: "computer-use", name: "Computer Use", kind: "computer" },
    });
    expect(extractToolActivityPresentation({ ...item, toolSurface: "browser" })).toEqual({
      toolSurface: "browser",
    });
    expect(
      extractToolActivityPresentation({ ...item, input: { code: "await fs.readFile(path);" } }),
    ).toEqual({});
  });

  it("replaces a failed Sky call's generic node REPL source", () => {
    const source = { key: "mcp:node_repl", name: "node repl", kind: "integration" };
    const item = {
      type: "dynamic_tool",
      toolName: "node_repl.js",
      title: "js",
      status: "failed",
      toolSource: source,
      input: {
        title: "Restrict the breakpoint to Git actions",
        code: "await sky.type_text({app:'T3 Code (Nightly)',text:'debug(ga.run)'});",
      },
    };
    expect(extractToolActivityPresentation(item)).toEqual({
      toolSurface: "computer",
      toolSource: { key: "computer-use", name: "Computer Use", kind: "computer" },
    });
    expect(
      extractToolActivityPresentation({
        ...item,
        input: { code: "await fetch('http://127.0.0.1/json/list');" },
      }),
    ).toEqual({ toolSource: source });
  });

  it("retains valid image paths independently of redacted output", () => {
    expect(
      extractToolActivityPresentation({ viewedImagePath: " /workspace/reference.webp " }),
    ).toEqual({ viewedImagePath: "/workspace/reference.webp" });
    for (const viewedImagePath of [
      "/workspace/README.md",
      "/workspace/a.png\nother",
      "x".repeat(4097) + ".png",
    ])
      expect(extractToolActivityPresentation({ viewedImagePath })).toEqual({});
  });

  it("does not infer presentation from provider-specific payload data", () => {
    expect(
      extractToolActivityPresentation({
        data: {
          item: {
            arguments: { code: 'await sky.click({ app: "Finder" })' },
            result: {
              _meta: {
                "codex/toolSurface": {
                  kind: "computerUse",
                  app: { kind: "displayName", displayName: "Finder" },
                },
              },
            },
          },
        },
      }),
    ).toEqual({});
  });

  // Not every brand serves /favicon.ico, which is where a "website" icon looks: cmem.ai returns 404.
  const logo = (domain: string) => ({
    _tag: "themed-logo",
    logoUrl: `https://www.google.com/s2/favicons?domain=${domain}&sz=64`,
  });

  it("names and brands every Claude-Mem server the same way", () => {
    const claudeMem = {
      key: "mcp:claude-mem",
      name: "Claude-Mem",
      kind: "integration",
      icon: logo("cmem.ai"),
    };
    for (const [key, name] of [
      ["mcp:mcp-search", "mcp search"],
      ["mcp:plugin_claude-mem_mcp-search", "claude-mem"],
      ["mcp:cmem", "cmem"],
      ["mcp:screddy-memory", "screddy memory"],
      ["mcp:asdk_app_6adf", "CMEM"],
    ])
      expect(
        extractToolActivityPresentation({ toolSource: { key, name, kind: "integration" } }),
      ).toEqual({ toolSource: claudeMem });
    expect(
      extractToolActivityPresentation({
        type: "dynamic_tool",
        toolName: "claude-mem__work_state_write",
      }),
    ).toEqual({ toolSource: claudeMem });
  });

  it("adds a known brand's logo without renaming the tool or replacing a logo it came with", () => {
    const composio = { key: "mcp:composio-tmn", name: "composio tmn", kind: "integration" };
    expect(extractToolActivityPresentation({ toolSource: composio })).toEqual({
      toolSource: { ...composio, icon: logo("composio.dev") },
    });
    const icon = { _tag: "themed-logo", logoUrl: "https://example.com/logo.png" };
    expect(extractToolActivityPresentation({ toolSource: { ...composio, icon } })).toEqual({
      toolSource: { ...composio, icon },
    });
    const unknown = { key: "mcp:corpus", name: "corpus", kind: "integration" };
    expect(extractToolActivityPresentation({ toolSource: unknown })).toEqual({
      toolSource: unknown,
    });
  });
});
