/**
 * Undo of session steps recorded in `src/app/sessions/sessions.ts`: renaming a session and
 * linking/unlinking this window's link groups with another session. Closing a window and
 * deleting an archived session are Rust entries (`CustomOp::SessionClose/SessionDelete`).
 */
import { applyLink, applyRename } from '../../sessions/sessions';
import { registerUndoHandler } from '../index';

interface Rename {
  id: string;
  name: string;
}

const rename = (p: Rename) => applyRename(p.id, p.name);
registerUndoHandler<Rename>('session.rename', { undo: rename, redo: rename });

interface Link {
  channel: string | null;
}

const link = (p: Link) => applyLink(p.channel);
registerUndoHandler<Link>('session.link', { undo: link, redo: link });
