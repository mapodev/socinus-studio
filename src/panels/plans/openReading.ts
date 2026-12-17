/**
 * Opens a plan reading in the reader (group A). Its own module: the "Today" strip and the topics
 * panel use it without pulling the whole plans panel (a lazy panel) into their chunks.
 */
import { useLinks } from '../../app/store';
import { openPanel } from '../../app/workspaceApi';
import { readingPassage } from './plans';

export function openReading(reading: [number, number]): void {
  useLinks.getState().setPassage('A', readingPassage(reading));
  openPanel('reader', {}, { reuse: true });
}
