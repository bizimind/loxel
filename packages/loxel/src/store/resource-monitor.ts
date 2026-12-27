import { create } from "zustand";

interface ResourceMonitorState {
  isOpen: boolean;
  open: () => void;
  close: () => void;
}

/** Whether the Resource Monitor is open. */
export const useResourceMonitorStore = create<ResourceMonitorState>()((set) => ({
  isOpen: false,
  open: () => set({ isOpen: true }),
  close: () => set({ isOpen: false }),
}));
