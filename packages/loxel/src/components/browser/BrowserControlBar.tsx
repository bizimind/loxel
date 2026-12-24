import { MousePointerClickIcon } from "lucide-react";

import type {
  BrowserControlPrompt,
  BrowserControlPromptAnswer,
} from "@/electron/browser-control-protocol";
import { terminalPhrase } from "@/lib/browser-control-names";

import { SitePermissionBar } from "./SitePermissionBar";

/**
 * A terminal (or a program outside Loxel) asks to control the tab: a new grant on its site, or to
 * add the site it went to. Allow grants this request only; Always allow on the site, in Allow's
 * menu, is offered unless the tab is incognito. Deny and closing the bar refuse.
 */
export function BrowserControlBar({
  prompt,
  onAnswer,
}: {
  prompt: BrowserControlPrompt;
  onAnswer: (answer: BrowserControlPromptAnswer) => void;
}) {
  const who = terminalPhrase(prompt.terminalLabel, true);
  const site = <span className="font-medium">{prompt.siteLabel}</span>;
  return (
    <SitePermissionBar
      requestKey={JSON.stringify(prompt)}
      icon={MousePointerClickIcon}
      onAllow={() => onAnswer("allow")}
      allowMenu={
        prompt.canAlwaysAllow
          ? [{ label: `Always allow on ${prompt.siteLabel}`, onSelect: () => onAnswer("always") }]
          : []
      }
      onBlock={() => onAnswer("deny")}
      blockLabel="Deny"
      onDismiss={() => onAnswer("deny")}
      dismissLabel="Close and deny"
    >
      {prompt.kind === "grant" ? (
        <>
          {who} wants to control this tab on {site} (it will act with your logins on this site)
        </>
      ) : (
        <>
          {who} wants to keep controlling this tab on {site}
        </>
      )}
    </SitePermissionBar>
  );
}
