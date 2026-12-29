/**
 * Global keybinding listener. Wire into App.tsx once.
 * Captures keydown events at the document level (capture phase), plus bound keystrokes the
 * Electron main process forwards from webviews, resolves them (including chords) via the
 * keybinding store, and dispatches the resulting actions.
 */

import { useEffect } from "react";

import { isInCenterArea } from "@/lib/focus-navigation";
import { onFocusTargetsChange } from "@/lib/focus-target-registry";
import { onWebviewFocus } from "@/lib/webview-focus";
import type { KeyCombo } from "@/store/keybindings/key-combo";
import { eventToKeyCombo, getBindingSteps, isModifierKey } from "@/store/keybindings/key-combo";
import { useKeybindingStore } from "@/store/keybindings/keybinding-store";
import { isMacWindowTilingKeystroke } from "@/store/keybindings/mac-window-tiling";
import { isMacWritingDirectionKeystroke } from "@/store/keybindings/mac-writing-direction";
import {
  cancelPendingChord,
  enabledActionOf,
  hasPendingChord,
  resolveKeystroke,
  usePendingChordStore,
} from "@/store/keybindings/pending-chord";
import { useSettingsStore } from "@/store/settings-store";

import { useActionHandler } from "./useActionHandler";

function isTextInput(target: EventTarget | null): boolean {
  if (!target || !(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  return target.isContentEditable;
}

/**
 * First keystroke of every binding the app handles where focus is now — what the main process
 * withholds from webviews. Tree actions and actions disabled in the current focus context (see
 * `ActionDef.isEnabled`) are left to the page.
 */
function firstKeystrokes(): string[] {
  const firstSteps = new Set<string>();
  for (const [binding, actions] of useKeybindingStore.getState().lookup) {
    if (!enabledActionOf(actions)) continue;
    firstSteps.add(getBindingSteps(binding)[0]!);
  }
  return [...firstSteps];
}

let lastInterception = "";

/** Whether keys typed in the window must reach its document as they are, to be recorded. */
function isRecordingKeys(): boolean {
  return (
    useSettingsStore.getState().isOpen ||
    Boolean(document.activeElement?.closest("[data-key-recorder]"))
  );
}

/**
 * Tell the main process which keystrokes to forward: from webviews, the first keystroke of each
 * binding, or every keystroke while a chord is in progress (its next key may be any key); from
 * the window itself, the bound ones macOS's text system would beep at
 * (mac-writing-direction.ts). Re-sent when bindings, chord state, focus or the Settings dialog
 * change; unchanged payloads are skipped.
 */
function syncKeystrokeInterception(): void {
  const setInterception = window.electronAPI?.setKeystrokeInterception;
  if (!setInterception) return;
  const combos = firstKeystrokes();
  const macOSVersion = window.electronAPI?.macOSVersion;
  const interception = {
    combos,
    captureAll: hasPendingChord(),
    window: isRecordingKeys()
      ? []
      : combos.filter((combo) => isMacWritingDirectionKeystroke(combo, macOSVersion)),
  };
  const serialized = JSON.stringify(interception);
  if (serialized === lastInterception) return;
  lastInterception = serialized;
  setInterception(interception);
}

/**
 * Outside the center, a bound Enter with modifiers its action ignores there (⌃⇧↩ maximizes a center
 * group, only from the center) acts as a plain Enter, as the modifiers are often still held from
 * ⌃⇧+arrow navigation into a side panel: the key is sent again without them, and a button or link
 * left to the browser's default is activated. Text fields keep the key as typed. Returns whether
 * the key was sent again.
 */
function resendAsPlainEnter(e: KeyboardEvent, combo: KeyCombo): boolean {
  const target = e.target;
  const hasModifiers = e.metaKey || e.ctrlKey || e.altKey || e.shiftKey;
  if (e.key !== "Enter" || !hasModifiers) return false;
  if (!(target instanceof HTMLElement) || isTextInput(target)) return false;
  if (isInCenterArea() || !useKeybindingStore.getState().lookup.has(combo)) return false;
  e.preventDefault();
  e.stopPropagation();
  const plain = new KeyboardEvent("keydown", {
    key: "Enter",
    code: e.code,
    bubbles: true,
    cancelable: true,
  });
  const isDefaultLeft = target.dispatchEvent(plain);
  const isActivatable = target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement;
  if (isDefaultLeft && isActivatable) target.click();
  return true;
}

export function useKeybindings(): void {
  const dispatch = useActionHandler();

  useEffect(() => {
    /** Resolve one keystroke. Returns whether it was consumed (must not reach the page). */
    function handleKeystroke(combo: KeyCombo, isRepeat: boolean): boolean {
      // Holding a chord's key past the repeat delay must not advance (and cancel) the chord.
      if (isRepeat && hasPendingChord()) return true;
      const result = resolveKeystroke(combo);
      if (result.kind === "action") dispatch(result.actionId);
      return result.kind !== "unbound";
    }

    function handleKeyDown(e: KeyboardEvent) {
      // Skip while the Settings dialog is open or a key recorder has focus (in the Settings app
      // panel), so the recorder captures bound combos
      const recording = e.target instanceof Element && e.target.closest("[data-key-recorder]");
      if (useSettingsStore.getState().isOpen || recording) {
        cancelPendingChord();
        return;
      }
      if (e.isComposing || isModifierKey(e.key)) return;

      // Don't intercept bare keypresses in text inputs — only modifier combos — unless they
      // complete a chord in progress.
      if (!hasPendingChord() && isTextInput(e.target) && !e.metaKey && !e.ctrlKey) return;

      const combo = eventToKeyCombo(e);
      if (!handleKeystroke(combo, e.repeat)) {
        if (resendAsPlainEnter(e, combo)) return;
        // Keep macOS window tiling keys from widgets that would consume them (the editor, the
        // terminal), without preventDefault, so the unhandled key reaches the Window menu.
        if (isMacWindowTilingKeystroke(combo, window.electronAPI?.macOSVersion)) {
          e.stopPropagation();
        }
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    }

    function handleWebviewKeystroke(combo: unknown, isRepeat: unknown) {
      if (typeof combo !== "string" || useSettingsStore.getState().isOpen) return;
      handleKeystroke(combo as KeyCombo, isRepeat === true);
    }

    const offWebviewKeystroke = window.electronAPI?.onWebviewKeystroke(handleWebviewKeystroke);
    const offLookup = useKeybindingStore.subscribe((state, prev) => {
      if (state.lookup !== prev.lookup) syncKeystrokeInterception();
    });
    const offChord = usePendingChordStore.subscribe((state, prev) => {
      if (state.steps.length > 0 !== prev.steps.length > 0) syncKeystrokeInterception();
    });
    const offSettings = useSettingsStore.subscribe((state, prev) => {
      if (state.isOpen !== prev.isOpen) syncKeystrokeInterception();
    });
    // Focus moving into a <webview> fires no focusin here. Focus leaving re-syncs one tick after
    // its focusout, once activeElement has moved on.
    const offWebviewFocus = onWebviewFocus(syncKeystrokeInterception);
    const syncAfterFocusLeaves = () => setTimeout(syncKeystrokeInterception, 0);
    const offFocusTargets = onFocusTargetsChange(syncKeystrokeInterception);
    syncKeystrokeInterception();

    // Capture phase ensures this fires before component-level handlers
    document.addEventListener("keydown", handleKeyDown, true);
    // Context-dependent actions change which keys a focused webview should give up.
    document.addEventListener("focusin", syncKeystrokeInterception);
    document.addEventListener("focusout", syncAfterFocusLeaves);
    window.addEventListener("blur", cancelPendingChord);
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true);
      document.removeEventListener("focusin", syncKeystrokeInterception);
      document.removeEventListener("focusout", syncAfterFocusLeaves);
      window.removeEventListener("blur", cancelPendingChord);
      offWebviewKeystroke?.();
      offWebviewFocus();
      offFocusTargets();
      offLookup();
      offChord();
      offSettings();
    };
  }, [dispatch]);
}
