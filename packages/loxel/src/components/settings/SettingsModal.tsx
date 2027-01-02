import type { LucideIcon } from "lucide-react";
import {
  CodeIcon,
  GlobeIcon,
  FileJson2Icon,
  FileTypeIcon,
  KeyboardIcon,
  PaletteIcon,
  PanelsLeftBottomIcon,
  PuzzleIcon,
  SettingsIcon,
  ShieldIcon,
  TerminalSquareIcon,
  XIcon,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { createPortal } from "react-dom";

import { AppPanelModeToggle } from "@/components/app-panels/AppPanelModeToggle";
import { Button } from "@/components/ui/button";
import { ModalErrorBoundary } from "@/components/ui/modal-error-boundary";
import { syncSchemas } from "@/lib/schema-sync";
import { cn } from "@/lib/utils";
import type { SettingsState } from "@/store/settings-store";
import { useSettingsStore } from "@/store/settings-store";

import { AppearanceSection } from "./AppearanceSection";
import { BrowserSection } from "./BrowserSection";
import { EditorSection } from "./EditorSection";
import { FileAssociationsSection } from "./FileAssociationsSection";
import { GeneralSection } from "./GeneralSection";
import { KeybindingsSection } from "./KeybindingsSection";
import { LayoutSection } from "./LayoutSection";
import { PluginsSection } from "./PluginsSection";
import { SchemasSection } from "./SchemasSection";
import { SecuritySection } from "./SecuritySection";
import { TerminalSection } from "./TerminalSection";

interface SectionDef {
  key: string;
  label: string;
  icon: LucideIcon;
}

const SECTIONS: SectionDef[] = [
  { key: "general", label: "General", icon: SettingsIcon },
  { key: "appearance", label: "Appearance", icon: PaletteIcon },
  { key: "keybindings", label: "Keybindings", icon: KeyboardIcon },
  { key: "layout", label: "Layout", icon: PanelsLeftBottomIcon },
  { key: "terminal", label: "Terminal", icon: TerminalSquareIcon },
  { key: "browser", label: "Browser", icon: GlobeIcon },
  { key: "editor", label: "Editor", icon: CodeIcon },
  { key: "schemas", label: "Schemas", icon: FileJson2Icon },
  { key: "fileAssociations", label: "File Associations", icon: FileTypeIcon },
  { key: "security", label: "Security", icon: ShieldIcon },
  { key: "plugins", label: "Plugins", icon: PuzzleIcon },
];

/**
 * A section below the first, with a divider above it. Light scrolls a section 1px past its
 * divider, so a section scrolled to the top does not show its divider right under the header's.
 */
const SECTION_CLASS = "border-border mt-8 border-t pt-8 not-dark:-scroll-mt-px";

export function SettingsModal() {
  const isOpen = useSettingsStore((s) => s.isOpen);
  const activeSection = useSettingsStore((s) => s.activeSection);
  const closeSettings = useSettingsStore((s) => s.closeSettings);

  // Live state for dirty tracking
  const theme = useSettingsStore((s) => s.theme);
  const themes = useSettingsStore((s) => s.themes);
  const layout = useSettingsStore((s) => s.layout);
  const terminal = useSettingsStore((s) => s.terminal);
  const editor = useSettingsStore((s) => s.editor);
  const fonts = useSettingsStore((s) => s.fonts);
  const schemas = useSettingsStore((s) => s.schemas);
  const fileAssociations = useSettingsStore((s) => s.fileAssociations);

  // Snapshot taken when modal opens
  const snapshotRef = useRef<string | null>(null);

  useEffect(() => {
    if (isOpen) {
      const { theme, themes, layout, terminal, editor, fonts, schemas, fileAssociations } =
        useSettingsStore.getState();
      snapshotRef.current = JSON.stringify({
        theme,
        themes,
        layout,
        terminal,
        editor,
        fonts,
        schemas,
        fileAssociations,
      });
    } else {
      snapshotRef.current = null;
    }
  }, [isOpen]);

  const isSettingsDirty = useMemo(() => {
    if (!snapshotRef.current) return false;
    return (
      JSON.stringify({
        theme,
        themes,
        layout,
        terminal,
        editor,
        fonts,
        schemas,
        fileAssociations,
      }) !== snapshotRef.current
    );
  }, [theme, themes, layout, terminal, editor, fonts, schemas, fileAssociations]);

  const saveDisabled = !isSettingsDirty;

  const handleSave = useCallback(() => {
    // Settings state is already in the store and auto-persisted — just close.
    // Trigger schema sync so changes take effect immediately.
    closeSettings();
    syncSchemas();
  }, [closeSettings]);

  const handleCancel = useCallback(() => {
    // Restore settings snapshot
    if (snapshotRef.current) {
      const parsed: unknown = JSON.parse(snapshotRef.current);
      if (typeof parsed === "object" && parsed !== null && "layout" in parsed) {
        useSettingsStore.setState(
          parsed as Pick<
            SettingsState,
            | "theme"
            | "themes"
            | "layout"
            | "terminal"
            | "editor"
            | "fonts"
            | "schemas"
            | "fileAssociations"
          >,
        );
      }
    }
    closeSettings();
  }, [closeSettings]);

  // Escape to cancel
  useEffect(() => {
    if (!isOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      // Escape in a dialog opened from Settings (such as the trust question) closes only it.
      const inDialog = e.target instanceof Element && e.target.closest("dialog[open]") !== null;
      if (e.key === "Escape" && !inDialog) handleCancel();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [isOpen, handleCancel]);

  // Scroll to the requested section when modal opens
  useEffect(() => {
    if (!isOpen) return;
    if (activeSection === "general") return;
    requestAnimationFrame(() => {
      const el = document.getElementById(`settings-${activeSection}`);
      if (el) el.scrollIntoView({ block: "start" });
    });
  }, [isOpen, activeSection]);

  const handleBackdropClick = useCallback(
    (e: React.MouseEvent) => {
      if (e.target === e.currentTarget) handleCancel();
    },
    [handleCancel],
  );

  if (!isOpen) return null;

  return createPortal(
    <ModalErrorBoundary name="Settings" onClose={handleCancel}>
      <div
        className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/20 dark:bg-black/50"
        onClick={handleBackdropClick}
      >
        <div className="bg-popover border-border flex max-h-[85vh] w-full max-w-[min(calc(100%-2rem),960px)] flex-col overflow-hidden rounded-lg border shadow-(--shadow-dialog)">
          {/* Full-width header */}
          <div className="border-border flex shrink-0 items-center justify-between border-b px-5 py-2">
            <span className="text-foreground text-sm font-semibold">Settings</span>
            <div className="flex items-center gap-1.5">
              <AppPanelModeToggle id="settings" className="p-1" />
              <button
                aria-label="Close"
                className="text-muted-foreground hover:text-foreground rounded-md p-1 transition-colors hover:bg-[var(--surface-2)]"
                onClick={handleCancel}
              >
                <XIcon className="size-4" />
              </button>
            </div>
          </div>

          <SettingsSections />

          {/* Footer */}
          <div className="border-border flex shrink-0 items-center justify-end gap-2 border-t px-5 py-2.5">
            <Button variant="ghost" size="xs" onClick={handleCancel}>
              Cancel
            </Button>
            <Button size="xs" disabled={saveDisabled} onClick={handleSave}>
              Save
            </Button>
          </div>
        </div>
      </div>
    </ModalErrorBoundary>,
    document.body,
  );
}

/**
 * Settings' sections: a nav of them beside one scroll container holding them all, shown by the
 * dialog and, `compact` (its nav as icons only, for the narrower column), by the app panel.
 */
export function SettingsSections({ compact = false }: { compact?: boolean }) {
  return (
    <div className="flex min-h-0 flex-1">
      {/* Left nav — CSS scrollspy via scroll-target-group */}
      <nav
        className={cn(
          "settings-scrollspy border-border not-dark:bg-card flex shrink-0 flex-col gap-0.5 border-r",
          compact ? "w-11 items-center p-1.5" : "w-[180px] p-3",
        )}
      >
        {SECTIONS.map((section) => (
          <a
            key={section.key}
            href={`#settings-${section.key}`}
            title={compact ? section.label : undefined}
            aria-label={compact ? section.label : undefined}
            className={cn(
              "settings-nav-link text-muted-foreground hover:bg-muted hover:text-foreground flex items-center gap-2 rounded-md text-left text-xs no-underline transition-colors",
              compact ? "p-2" : "px-2.5 py-1.5",
            )}
          >
            <section.icon className="size-3.5" />
            {!compact && section.label}
          </a>
        ))}
      </nav>

      {/* Right content — all sections in one scroll container */}
      <div className={cn("flex-1 overflow-y-auto scroll-smooth", compact ? "p-4" : "p-5")}>
        <div id="settings-general">
          <GeneralSection />
        </div>

        <div id="settings-appearance" className={SECTION_CLASS}>
          <AppearanceSection />
        </div>

        <div id="settings-keybindings" className={SECTION_CLASS}>
          <KeybindingsSection />
        </div>

        <div id="settings-layout" className={SECTION_CLASS}>
          <LayoutSection />
        </div>

        <div id="settings-terminal" className={SECTION_CLASS}>
          <TerminalSection />
        </div>

        <div id="settings-browser" className={SECTION_CLASS}>
          <BrowserSection />
        </div>

        <div id="settings-editor" className={SECTION_CLASS}>
          <EditorSection />
        </div>

        <div id="settings-schemas" className={SECTION_CLASS}>
          <SchemasSection />
        </div>

        <div id="settings-fileAssociations" className={SECTION_CLASS}>
          <FileAssociationsSection />
        </div>

        <div id="settings-security" className={SECTION_CLASS}>
          <SecuritySection />
        </div>

        <div id="settings-plugins" className={SECTION_CLASS}>
          <PluginsSection />
        </div>
      </div>
    </div>
  );
}
