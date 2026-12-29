import { create } from 'zustand';
import type { PickedElement } from '@/lib/visualEdit';

/** Visual edit: the preview is waiting for a tap (picking), or an element was picked for the change box. Shared by PreviewPane and ChatPanel. */
interface VisualEditState {
  picking: boolean;
  picked: PickedElement | null;
  setPicking: (on: boolean) => void;
  setPicked: (el: PickedElement | null) => void;
  clear: () => void;
  /** Quick edit: the next reload of the preview (the saved edit) keeps the pick, so the card can show "Saved" and Undo. */
  keepOnReload: boolean;
  keepPickOnNextReload: () => void;
  /** The preview frame loaded a new page: the pick is stale unless a quick edit asked to keep it. */
  frameChanged: () => void;
}

export const useVisualEditStore = create<VisualEditState>((set) => ({
  picking: false,
  picked: null,
  setPicking: (on) => set({ picking: on, ...(on ? { picked: null } : {}) }),
  setPicked: (el) => set({ picked: el, picking: false }),
  clear: () => set({ picking: false, picked: null, keepOnReload: false }),
  keepOnReload: false,
  keepPickOnNextReload: () => set({ keepOnReload: true }),
  frameChanged: () => set((s) => (s.keepOnReload ? { keepOnReload: false } : { picking: false, picked: null })),
}));
