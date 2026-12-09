import type { EnvironmentId, SecretReference, UnifiedSettings } from "@t3tools/contracts";
import { useState } from "react";

import { useUpdateEnvironmentSettings } from "../../hooks/useSettings";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { SecretSourceInput, useSecretSources } from "./SecretSourceInput";

/** Pair this environment's server with a Token Monitor hub; the secret stays on that server. */
export function PairTokenHubDialog({
  open,
  onOpenChange,
  environmentId,
  environmentLabel,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
  readonly tokenHub: UnifiedSettings["tokenHub"];
}) {
  const updateSettings = useUpdateEnvironmentSettings(environmentId);
  const [url, setUrl] = useState("");
  const secretSources = useSecretSources(environmentId);
  const [secretDraft, setSecretDraft] = useState<string | SecretReference>("");
  const [secretValid, setSecretValid] = useState(true);
  const secret = typeof secretDraft === "string" ? secretDraft.trim() : secretDraft;
  const trimmedUrl = url.trim();
  const canSave = secretValid && trimmedUrl.length > 0 && secret !== "";

  const reset = () => {
    setUrl("");
    setSecretDraft("");
    setSecretValid(true);
  };

  const save = () => {
    if (!canSave) return;
    updateSettings({
      tokenHub: { url: trimmedUrl, secret, enabled: true },
    });
    reset();
    onOpenChange(false);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) reset();
        onOpenChange(next);
      }}
    >
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>Pair a token hub</DialogTitle>
          <DialogDescription>
            Read live token usage and limits from a Token Monitor hub for every device paired with
            it, next to the usage {environmentLabel} already counts. The secret stays on that
            server.
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <form
            className="grid gap-4"
            onSubmit={(event) => {
              event.preventDefault();
              save();
            }}
          >
            <div className="grid gap-1.5">
              <Label htmlFor="token-hub-url">Hub URL</Label>
              <Input
                id="token-hub-url"
                placeholder="https://hub.example.com/tm"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                autoFocus
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="token-hub-secret">Hub secret</Label>
              <SecretSourceInput
                id="token-hub-secret"
                aria-label="Hub secret"
                value={secretDraft}
                sources={secretSources}
                onChange={(event) => setSecretDraft(event.target.value)}
                onSecretChange={(next) => setSecretDraft(next ?? "")}
                onValidityChange={setSecretValid}
              />
            </div>
          </form>
        </DialogPanel>
        <DialogFooter variant="bare">
          <Button
            variant="outline"
            onClick={() => {
              reset();
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button onClick={save} disabled={!canSave}>
            Pair hub
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
