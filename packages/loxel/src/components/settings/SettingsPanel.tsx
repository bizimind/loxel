import { SettingsIcon } from "lucide-react";
import { useEffect } from "react";

import { AppPanelHeader } from "@/components/app-panels/AppPanelHeader";
import { syncSchemas } from "@/lib/schema-sync";
import { useSettingsStore } from "@/store/settings-store";

import { SettingsSections } from "./SettingsModal";

/**
 * Settings as an app panel, in the column beside its toolbar: its sections with their nav as icons.
 * Unlike the dialog it has no Save or Cancel: what is changed applies at once, so the window can be
 * watched as it changes (the dialog's changes apply live too, Cancel taking them back).
 */
export function SettingsPanel() {
  const activeSection = useSettingsStore((s) => s.activeSection);

  // Scroll to the section asked for (`openSettings(section)`), as it opens and after.
  useEffect(() => {
    if (activeSection === "general") return;
    requestAnimationFrame(() => {
      document.getElementById(`settings-${activeSection}`)?.scrollIntoView({ block: "start" });
    });
  }, [activeSection]);

  // Schema changes are synced when the dialog is saved; here, when the panel closes.
  useEffect(
    () => () => {
      void syncSchemas();
    },
    [],
  );

  return (
    <div className="flex h-full flex-col">
      <AppPanelHeader id="settings" title="Settings" Icon={SettingsIcon} />
      <SettingsSections compact />
    </div>
  );
}
