#!/usr/bin/env bash
set -euo pipefail

pnpm --filter @t3tools/mobile exec vp test run src/features/home/MissionContext.test.tsx src/features/home/buildMissionContext.test.ts src/features/home/desktopSnapshot.test.ts src/features/home/missionOrbit.test.ts src/features/home/screemVoice.test.ts
pnpm --filter @t3tools/shared exec vp test run src/agentSwarm.test.ts src/usageLimits.test.ts src/grokBotPrompt.test.ts src/serverSettings.test.ts src/followUpSuggestion.test.ts src/modelCollaboration.test.ts
pnpm --filter @t3tools/scripts exec vp test run vendor-submodule.test.ts
pnpm --filter @t3tools/contracts exec vp test run src/orchestrationV2Lineage.test.ts
pnpm --filter @t3tools/client-runtime exec vp test run src/state/swarm.test.ts src/state/threadShell.test.ts
pnpm --filter t3 exec vp test run src/mcp/toolkits/missionControl.test.ts
pnpm --filter t3 exec vp test run src/selfPrompt/threadSelfPrompt.test.ts src/selfPrompt/SelfPromptCore.test.ts src/promptSuggestion/promptSuggestion.test.ts src/promptSuggestion/PromptSuggestionWorker.test.ts
pnpm --filter @t3tools/evals exec vp test run self-prompt/run.test.ts
pnpm --filter t3 exec vp test run src/orchestration-v2/ThreadSettlementService.test.ts src/orchestration-v2/ProjectionSettlement.test.ts
pnpm exec vp test run integrations/imessage-bridge/ledger.test.ts
pnpm --filter t3 exec vp test run src/usage/UsageService.test.ts -t "usage folders added in Settings|usage account is turned off"
pnpm --filter @t3tools/web exec vp test run --project unit src/components/usage/usageAccounts.test.ts src/components/MissionControl.logic.test.ts src/components/desktop/desktopUsageSnapshot.test.ts src/components/chat/usePromptSuggestion.test.ts src/components/chat/pendingUserInputLayout.test.ts src/components/Sidebar.logic.test.ts src/components/chat/splitPaneSelection.test.ts src/workspaceChromeHidden.test.ts
pnpm --filter @t3tools/desktop exec vp test run src/window/DesktopWindow.test.ts src/preview/Manager.test.ts src/missionControl src/hostAutomations/hostAutomations.test.ts src/ipc/methods/missionControl.test.ts src/ipc/methods/missionControlSocket.test.ts src/backend/DesktopStaleServer.test.ts src/backend/DesktopBackendManager.test.ts src/backend/DesktopBackendPool.test.ts src/app/DesktopTokenMonitorPlugin.test.ts src/ipc/methods/tokenMonitorSection.test.ts src/ipc/methods/tokenMonitorPanel.test.ts src/ipc/methods/tokenUsage.test.ts src/electron/ElectronShell.test.ts src/app/DesktopApp.test.ts
pnpm --filter @t3tools/web exec vp test run --project browser --no-file-parallelism \
  src/components/MissionControlHandoffButton.browser.test.tsx \
  src/components/MissionControlPriorities.browser.test.tsx \
  src/components/settings/HostAutomationsSection.browser.test.tsx \
  src/components/usage/UsageAccountBreakdown.browser.test.tsx \
  src/components/MissionControlTokenBar.browser.test.tsx \
  src/components/sidebar/SidebarChrome.browser.test.tsx \
  src/components/onboarding/WelcomePage.import.browser.test.tsx \
  src/components/ChatView.modelPick.browser.test.tsx \
  src/components/ChatView.splitComposer.browser.test.tsx \
  src/components/chat/SplitThreadWorkspace.browser.test.tsx \
  src/components/chat/ComposerPendingUserInputPanel.layout.browser.test.tsx \
  src/components/chat/QueuedRunsControl.browser.test.tsx \
  src/components/chat/MessagesTimeline.browser.test.tsx \
  src/components/WorkspaceChromeHideButton.browser.test.tsx \
  src/lib/pageKeyScrolling.browser.test.ts
pnpm --filter @t3tools/web exec vp test run --project unit src/components/chat/pageScrollController.test.ts
