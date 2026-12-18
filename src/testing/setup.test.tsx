// @vitest-environment happy-dom
import { getConfig } from '@testing-library/react';
import { expect, it } from 'vitest';
import { timingScale } from './budget';

it('stretches the default test timeout and Testing Library waits by the timing scale (setup.ts)', ({ task }) => {
  expect(task.timeout).toBe(5_000 * timingScale());
  expect(getConfig().asyncUtilTimeout).toBe(1_000 * timingScale());
});
