// ESLint runs only the React hooks rules (rules-of-hooks, exhaustive-deps); style is not linted.
// `npx vitest run` enforces it through `src/app/hooks.lint.test.ts`; `npm run lint` runs it alone.
//
// Parser: Babel with its TypeScript syntax plugin (syntax only, no type information). typescript-eslint
// is not used because it needs the classic TypeScript compiler API (< 6.1), and this repo builds
// with TypeScript 7 (native), which has none.
import babelParser from '@babel/eslint-parser';
import reactHooks from 'eslint-plugin-react-hooks';

/** Babel parser options for TypeScript syntax, with or without JSX. */
const parser = (jsx) => ({
  parser: babelParser,
  parserOptions: {
    requireConfigFile: false,
    babelOptions: {
      babelrc: false,
      configFile: false,
      parserOpts: { plugins: jsx ? ['typescript', 'jsx'] : ['typescript'] },
    },
  },
});

export default [
  { files: ['src/**/*.ts'], languageOptions: parser(false) },
  { files: ['src/**/*.tsx'], languageOptions: parser(true) },
  {
    files: ['src/**/*.{ts,tsx}'],
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'error',
    },
  },
];
