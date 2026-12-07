/** Remembered state of the context rail in the reader (open/closed), shared by all readers. */
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface RailState {
  open: boolean;
  setOpen: (open: boolean) => void;
}

export const useRail = create<RailState>()(
  persist(
    (set) => ({
      open: true,
      setOpen: (open) => set({ open }),
    }),
    { name: 'sozzini.contextRail' },
  ),
);
