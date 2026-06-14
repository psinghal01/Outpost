import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';
import { defineConfig, globalIgnores } from 'eslint/config';

export default defineConfig([
  globalIgnores(['dist/**', 'node_modules/**', 'public/**']),

  {
    files: ['src/**/*.{ts,tsx}'],
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    linterOptions: {
      reportUnusedDisableDirectives: 'warn',
    },
    languageOptions: {
      globals: globals.browser,
    },
    rules: {
      // ---- Tier A: Strict Errors (Zero Tolerance) ----
      'react-hooks/rules-of-hooks': 'error',
      'no-irregular-whitespace': 'error',

      // ---- Tier B: Warnings (Monitored & Tracked) ----
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-unused-vars': [
        'warn',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-console': ['warn', { allow: ['warn', 'error'] }],
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],

      // ---- Tier C: Pragmatic settings for 3D/Canvas UI ----
      '@typescript-eslint/no-explicit-any': 'off',
      'react-hooks/static-components': 'off',
    },
  },

  // Config files: Node globals & disable browser-specific rules
  {
    files: ['*.config.{js,ts,mjs}', 'vite.config.ts'],
    extends: [js.configs.recommended, tseslint.configs.recommended],
    languageOptions: {
      globals: globals.node,
    },
    rules: {
      'no-console': 'off',
      '@typescript-eslint/no-unused-vars': 'off',
    },
  },
]);
