/**
 * Entry points "Ask this work" / "Ask this author" / "Ask these works" (FEATURES B21): open the
 * answer panel scoped, with the label of its scope chip. An open answer panel is reused and keeps
 * its question, which is then asked again within the new scope.
 */
import { openPanel } from '../../app/workspaceApi';
import type { AnswerScope } from './scope';
import './texts';

export function askAbout(scope: AnswerScope, label?: string | null): void {
  openPanel('answer', { scope, scopeLabel: label ?? null, nav: Date.now() }, { reuse: true });
}
