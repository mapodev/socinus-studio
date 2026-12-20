// @vitest-environment happy-dom
/**
 * The prompter's live line (package S8): the Live Studio's on air and next, with a red dot while
 * the stream is live, in the panel and in the second-screen frame; no line while the studio is closed.
 */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { translate } from '../../app/i18n';
import { DEFAULT_SETTINGS, IDLE_CLOCK, type PrompterBlock } from './model';
import { PrompterView } from './PrompterView';
import { prompterFrame } from './screen';
import './texts';

afterEach(cleanup);

const blocks: PrompterBlock[] = [{ cueId: 'a', kind: 'point', title: 'Gottes Liebe', plannedS: 60, main: true, paragraphs: [] } as unknown as PrompterBlock];
const t = (k: string, v?: Record<string, string | number>) => translate('de', k, v);

describe('prompter live line', () => {
  it('shows on air and next with a red dot while live, none while the Live Studio is closed', () => {
    const { container, rerender } = render(<PrompterView blocks={blocks} current={0} jump={0} playing={false} settings={DEFAULT_SETTINGS} clock={IDLE_CLOCK} live={{ onAir: 'I Gottes Liebe', next: 'Röm 5,8', live: true }} t={t} />);
    expect(screen.getByText('I Gottes Liebe', { exact: false })).toBeTruthy();
    expect(screen.getByText('Röm 5,8', { exact: false })).toBeTruthy();
    expect(screen.getByRole('img', { name: 'Live' })).toBeTruthy();
    rerender(<PrompterView blocks={blocks} current={0} jump={0} playing={false} settings={DEFAULT_SETTINGS} clock={IDLE_CLOCK} live={{ onAir: '', next: 'Röm 5,8', live: false }} t={t} />);
    expect(screen.queryByRole('img', { name: 'Live' })).toBeNull();
    expect(container.querySelector('.prompter-live')?.textContent).toContain('Auf Sendung: –');
    rerender(<PrompterView blocks={blocks} current={0} jump={0} playing={false} settings={DEFAULT_SETTINGS} clock={IDLE_CLOCK} live={null} t={t} />);
    expect(container.querySelector('.prompter-live')).toBeNull();
  });

  it('goes to the second screen with the frame', () => {
    const live = { onAir: 'I Gottes Liebe', next: '', live: true };
    expect(prompterFrame({ title: 'T', blocks, current: 0, jump: 0, playing: false, settings: DEFAULT_SETTINGS, clock: IDLE_CLOCK, live }).live).toEqual(live);
  });
});
