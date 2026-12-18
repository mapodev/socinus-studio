/**
 * Runs before every test file (vite.config.ts `test.setupFiles`): the default wait of Testing
 * Library's `waitFor`/`findBy*` (1 s) scales with SOZZINI_TIMING_SCALE, like the test timeouts.
 */
import { configure } from '@testing-library/dom';
import { timingScale } from './budget';

configure({ asyncUtilTimeout: 1000 * timingScale() });
