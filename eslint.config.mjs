import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import vterm from './eslint-rules/no-ui-literals.mjs';

const nodeOnly = ['node:*', 'fs', 'path', 'os', 'child_process', 'net', 'crypto', 'util'];

export default defineConfig(
  {
    ignores: [
      // Agent worktrees of parallel tracks live inside the checkout; they lint themselves.
      '.claude/**',
      'out/**',
      'dist/**',
      'node_modules/**',
      'native/vtnative/build/**',
      'test-results/**',
      'playwright-report/**',
      'coverage/**',
    ],
  },
  js.configs.recommended,
  tseslint.configs.recommendedTypeChecked,
  tseslint.configs.strict,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.node },
    },
    plugins: { vterm },
    rules: {
      '@typescript-eslint/consistent-type-imports': ['error', { fixStyle: 'inline-type-imports' }],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      '@typescript-eslint/no-unnecessary-condition': 'error',
      '@typescript-eslint/prefer-nullish-coalescing': 'error',
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      eqeqeq: ['error', 'always'],
      'no-console': 'error',
      'no-warning-comments': [
        'error',
        { terms: ['todo', 'fixme', 'xxx', 'hack'], location: 'anywhere' },
      ],
      'prefer-const': 'error',
    },
  },
  {
    files: ['**/*.mjs', '**/*.js', '**/*.cjs'],
    extends: [tseslint.configs.disableTypeChecked],
    rules: { 'no-console': 'off' },
  },
  {
    files: ['src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [...nodeOnly, 'electron', 'react', 'react-dom'] },
      ],
    },
  },
  {
    files: ['src/daemon/**/*.ts'],
    rules: { 'no-restricted-imports': ['error', { patterns: ['electron', 'react'] }] },
  },
  {
    files: ['src/renderer/**/*.{ts,tsx}'],
    languageOptions: { globals: { ...globals.browser } },
    plugins: { 'react-hooks': reactHooks },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'no-restricted-imports': ['error', { patterns: [...nodeOnly, 'electron'] }],
      'vterm/no-ui-literals': 'error',
    },
  },
  {
    files: ['src/main/**/*.ts'],
    rules: {
      'vterm/no-ui-literals': [
        'error',
        {
          properties: [
            'label',
            'sublabel',
            'toolTip',
            'message',
            'detail',
            'buttons',
            'checkboxLabel',
            'buttonLabel',
            'title',
          ],
        },
      ],
    },
  },
  {
    files: ['tests/**/*.ts', 'scripts/**/*.{ts,mjs}'],
    // Terminal tests assert on escape sequences, so control characters in regexes are the point.
    rules: { 'no-console': 'off', 'no-control-regex': 'off' },
  },
);
