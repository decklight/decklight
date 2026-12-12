import globals from 'globals';

const node = ['cli/**/*.mjs', 'tools/**/*.mjs', 'test/*.mjs', 'build.mjs'];
const browser = ['src/**/*.js', 'src/**/*.mjs'];
const shared = ['shared/**/*.js', 'shared/**/*.mjs'];

export default [
  {
    files: [...node, ...browser, ...shared],
    linterOptions: { reportUnusedDisableDirectives: 'error' },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['error', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }],
      eqeqeq: ['error', 'always', { null: 'ignore' }],
      'no-implicit-coercion': ['error', { allow: ['!!'] }],
      'no-self-assign': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': ['error', { checkLoops: 'allExceptWhileTrue' }],
      'no-dupe-keys': 'error',
      'no-fallthrough': 'error',
      'require-await': 'warn',
    },
  },
  { files: node, languageOptions: { globals: globals.nodeBuiltin } },
  // These Node files pass functions to a browser for evaluation.
  {
    files: ['test/cross-engine.mjs', 'test/edit-e2e.mjs', 'tools/site-clip.mjs', 'tools/video-live.mjs'],
    languageOptions: { globals: globals.browser },
  },
  {
    files: browser,
    languageOptions: {
      globals: {
        ...globals.browser,
        __DECKLIGHT_THEMES__: 'readonly',
        __DECKLIGHT_PACKS__: 'readonly',
        __DECKLIGHT_VERSION__: 'readonly',
      },
    },
  },
  // Existing bindings whose removal merits a separate review.
  {
    files: [
      'cli/edit.mjs', 'src/core/editmode.js', 'src/core/engine.js',
      'src/core/narration.js', 'src/core/narration-on-screen.js', 'src/core/review.js', 'src/core/shapes.js',
      'shared/brand-palette.mjs',
    ],
    rules: { 'no-unused-vars': ['warn', { args: 'none', caughtErrors: 'none', ignoreRestSiblings: true }] },
  },
  // Keep the emitted runtime bytes stable while introducing the checks.
  {
    files: [
      'src/core/chartdata.js', 'src/core/charts.js', 'src/core/inspect-facts.js',
      'src/core/inspector.js', 'src/core/themes.js', 'shared/chart-spec.mjs',
    ],
    rules: { 'no-implicit-coercion': ['warn', { allow: ['!!'] }] },
  },
];
