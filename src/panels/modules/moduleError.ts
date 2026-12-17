/**
 * Explains a module error in the UI language (shared by the module panels; kept out of the lazy
 * Modules panel). Errors without a translated `[module:<code>]` get a generic sentence, never the raw
 * backend text; the Modules panel shows that text under "Details".
 */
import { useT } from '../../app/i18n';
import { moduleErrorCode } from '../../ipc/modules';

export function useModuleError(): (e: unknown) => string {
  const t = useT();
  return (e) => {
    const code = moduleErrorCode(e);
    const key = `modules.err.${code}`;
    const text = code ? t(key) : key;
    return text === key ? t('modules.errFallback') : text;
  };
}
