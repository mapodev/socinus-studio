/** Public entry point: opens the share panel for a passage, a work quotation or a Strong word. */
import { openPanel } from '../../app/workspaceApi';
import type { ShareParams } from '../../share/load';

export type { ShareParams };

export function openShare(params: ShareParams): void {
  openPanel('share', { share: params }, { reuse: true });
}
