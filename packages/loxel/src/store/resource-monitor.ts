import { create } from "zustand";

import { opensAsPanel, useAppPanelsStore } from "./app-panels";

interface ResourceMonitorState {
  /** Whether the dialog is open (in its panel mode it opens in the app panel column). */
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

/** Whether the Resource Monitor dialog is open. */
export const useResourceMonitorStore = create<ResourceMonitorState>()((set) => ({
  isOpen: false,
  open: () => {
    if (opensAsPanel("resourceMonitor")) useAppPanelsStore.getState().setOpen("resourceMonitor");
    else set({ isOpen: true });
  },
  close: () => set({ isOpen: false }),
}));
