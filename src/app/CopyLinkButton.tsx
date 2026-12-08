/** "Copy link" (FEATURES N45): puts a `socinusstudio://` link on the clipboard. References only. */
import { Link2 } from 'lucide-react';
import type { DeepLink } from '../core/deeplink';
import { linksApi } from '../ipc/api';
import { copyLink } from './deeplinks';
import { useT } from './i18n';

/** A small icon button; `link` may be a function so the link is built at click time. */
export function CopyLinkButton({ link, className = 'icon-btn', size = 15 }: { link: DeepLink | (() => DeepLink | Promise<DeepLink>); className?: string; size?: number }) {
  const t = useT();
  return (
    <button
      type="button"
      className={className}
      title={t('link.copy')}
      aria-label={t('link.copy')}
      onClick={() => void Promise.resolve(typeof link === 'function' ? link() : link).then(copyLink)}
    >
      <Link2 size={size} />
    </button>
  );
}

/** "Copy link" of a note document, Bible study or sermon (`socinusstudio://note/<uid>`). */
export function CopyDocLinkButton({ documentId, className = 'note-tool' }: { documentId: number; className?: string }) {
  return <CopyLinkButton className={className} size={16} link={async () => ({ kind: 'note', uid: await linksApi.documentUid(documentId) })} />;
}
