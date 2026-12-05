import { CustomMcpServer } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { PlusIcon } from "lucide-react";
import { useState, type FormEvent } from "react";

import {
  persistClientSettingsUpdate,
  useClientSettings,
  useClientSettingsHydrated,
} from "~/hooks/useSettings";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SettingsPageContainer, SettingsSection } from "./settingsLayout";

const isCustomMcpServer = Schema.is(CustomMcpServer);

export function McpIntegrationsSettings() {
  const servers = useClientSettings((settings) => settings.customMcpServers);
  const hydrated = useClientSettingsHydrated();
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function saveServers(
    update: (current: readonly CustomMcpServer[]) => readonly CustomMcpServer[],
  ) {
    setSaving(true);
    setError("");
    let saved = false;
    try {
      await persistClientSettingsUpdate((settings) => ({
        ...settings,
        customMcpServers: update(settings.customMcpServers),
      }));
      saved = true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save MCP settings.");
    }
    setSaving(false);
    return saved;
  }

  async function addServer(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const server = { name: name.trim(), url: url.trim() };
    if (!isCustomMcpServer(server)) {
      setError(
        "Enter a server name and an HTTP or HTTPS URL without credentials, a query, or a fragment.",
      );
      return;
    }
    server.url = new URL(server.url).href;
    if (
      await saveServers((current) => {
        if (current.some((entry) => entry.url === server.url)) {
          throw new Error("An MCP server with this URL is already saved.");
        }
        return [...current, server];
      })
    ) {
      setName("");
      setUrl("");
    }
  }

  return (
    <SettingsPageContainer>
      <SettingsSection id="custom-mcp-servers" title="Custom MCP servers">
        <form className="space-y-3 p-3 sm:p-4" onSubmit={(event) => void addServer(event)}>
          <p className="text-sm text-muted-foreground">
            Save MCP server URLs on this device for later setup.
          </p>
          <div className="grid gap-3 sm:grid-cols-[1fr_2fr]">
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="mcp-server-name">Name</Label>
              <Input
                id="mcp-server-name"
                value={name}
                maxLength={80}
                required
                disabled={!hydrated || saving}
                onChange={(event) => setName(event.currentTarget.value)}
              />
            </div>
            <div className="min-w-0 space-y-1.5">
              <Label htmlFor="mcp-server-url">Server URL</Label>
              <Input
                id="mcp-server-url"
                type="url"
                placeholder="https://example.com/mcp"
                value={url}
                maxLength={2048}
                required
                disabled={!hydrated || saving}
                onChange={(event) => setUrl(event.currentTarget.value)}
              />
            </div>
          </div>
          <Button type="submit" size="sm" disabled={!hydrated || saving}>
            <PlusIcon />
            Add MCP server
          </Button>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
        </form>
        {servers.length > 0 && (
          <ul className="divide-y divide-border border-t border-border">
            {servers.map((server) => (
              <li key={server.url} className="flex items-center justify-between gap-3 p-3 sm:p-4">
                <div className="min-w-0">
                  <div className="break-words text-sm font-medium">{server.name}</div>
                  <div className="break-all text-xs text-muted-foreground">{server.url}</div>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={saving}
                  aria-label={`Remove ${server.name}`}
                  onClick={() =>
                    void saveServers((current) =>
                      current.filter((entry) => entry.url !== server.url),
                    )
                  }
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        )}
      </SettingsSection>
    </SettingsPageContainer>
  );
}
