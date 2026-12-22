/** Open state of the template gallery (Window › Workspace Templates…, ⌘K, start page, first steps). */
import { create } from 'zustand';

/** A gallery entry: `b:<id>` a built-in template, `u:<name>` one of the user's own. */
export type TemplateKey = `b:${string}` | `u:${string}`;

interface GalleryState {
  open: boolean;
  /** The entry shown in the preview. */
  selected: TemplateKey;
  show: (selected?: TemplateKey) => void;
  close: () => void;
  select: (key: TemplateKey) => void;
}

export const useTemplateGallery = create<GalleryState>()((set) => ({
  open: false,
  selected: 'b:study',
  show: (selected) => set((s) => ({ open: true, selected: selected ?? s.selected })),
  close: () => set({ open: false }),
  select: (selected) => set({ selected }),
}));

export function openTemplateGallery(selected?: TemplateKey): void {
  useTemplateGallery.getState().show(selected);
}
