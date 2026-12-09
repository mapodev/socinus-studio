/** The user's names of the highlight colours, reloaded when highlights change (all windows). */
import { useMemo } from 'react';
import { inTauri } from '../../ipc/api';
import { highlightsApi } from '../../ipc/highlights';
import { useUserData } from '../../app/userData';
import { namesOf, type ColorNames } from './model';

export function useColorNames(): ColorNames {
  const labels = useUserData(() => (inTauri() ? highlightsApi.labels() : Promise.resolve([])), ['highlights'], []);
  return useMemo(() => namesOf(labels.data), [labels.data]);
}
