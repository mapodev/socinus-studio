/** Explains a module error in the UI language (shared by the module panels; kept out of the lazy Modules panel). */
import { useT } from '../../app/i18n';
import { moduleErrorCode } from '../../ipc/modules';

export function useModuleError(): (e: unknown) => string {
  const t = useT();
  return (e) => {
    const code = moduleErrorCode(e);
    if (!code) return String(e);
    const key = `modules.err.${code}`;
    const text = t(key);
    return text === key ? String(e) : text;
  };
}
