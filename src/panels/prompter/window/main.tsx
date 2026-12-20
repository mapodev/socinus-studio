/**
 * Entry of the teleprompter window (`prompter.html`, FEATURES A5): the prompter picture full
 * screen. Receives frames from the workspace window that opened it (`?owner=` in the address),
 * reports keys and the cue under its reading line back; it calls no app commands.
 */
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { emitTo, listen } from '@tauri-apps/api/event';
import '../../../theme/fonts.css';
import '../prompter.css';
import '../texts';
import '../../sermon/texts';
import { translate } from '../../../app/i18n';
import { applyTheme } from '../../../theme/theme';
import { presentOwner } from '../../slides/sync';
import { PrompterView } from '../PrompterView';
import { EV_P_CUE, EV_P_FRAME, EV_P_KEY, EV_P_READY, type PrompterFrame } from '../sync';

applyTheme('black');
const OWNER = presentOwner(window.location.search);

function PrompterWindow() {
  const [frame, setFrame] = useState<PrompterFrame | null>(null);
  useEffect(() => {
    let off: (() => void) | undefined;
    let gone = false;
    void listen<PrompterFrame>(EV_P_FRAME, (e) => setFrame(e.payload)).then((u) => {
      if (gone) u();
      else off = u;
      void emitTo(OWNER, EV_P_READY);
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      e.preventDefault();
      void emitTo(OWNER, EV_P_KEY, e.key);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      gone = true;
      off?.();
      window.removeEventListener('keydown', onKey);
    };
  }, []);
  if (!frame) return null;
  document.documentElement.lang = frame.lang;
  return (
    <PrompterView
      blocks={frame.blocks}
      current={frame.current}
      jump={frame.jump}
      playing={frame.playing}
      settings={frame.settings}
      clock={frame.clock}
      live={frame.live}
      t={(key, vars) => translate(frame.lang, key, vars)}
      onCue={(i) => void emitTo(OWNER, EV_P_CUE, i)}
    />
  );
}

createRoot(document.getElementById('prompter-root')!).render(
  <StrictMode>
    <PrompterWindow />
  </StrictMode>,
);
