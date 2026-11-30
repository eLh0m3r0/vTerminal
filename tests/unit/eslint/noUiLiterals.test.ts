import { resolve } from 'node:path';
import { RuleTester, type Rule } from 'eslint';
import { describe, it } from 'vitest';

// RuleTester registers its cases through these hooks.
RuleTester.describe = describe;
RuleTester.it = it;
RuleTester.itOnly = it.only;

// The rule is plain JavaScript (loaded by ESLint itself); a computed specifier keeps TypeScript
// from looking for a declaration file.
const rulePath = resolve('eslint-rules/no-ui-literals.mjs');
const { noUiLiterals } = (await import(rulePath)) as { noUiLiterals: Rule.RuleModule };

const tester = new RuleTester({
  languageOptions: {
    ecmaVersion: 2024,
    sourceType: 'module',
    parserOptions: { ecmaFeatures: { jsx: true } },
  },
});

tester.run('no-ui-literals (JSX)', noUiLiterals, {
  valid: [
    'const a = <div>{t("x")}</div>;',
    'const a = <span>·</span>;',
    'const a = <span> × — 42 </span>;',
    'const a = <div title={t("x")} aria-label={label} />;',
    'const a = <div className="pane-header" data-id="abc" />;',
    'const a = <input type="text" />;',
    'const a = <div>{count}</div>;',
    'const a = <div title={`${a} b`} />;',
    'const a = { label: "Not checked without the option" };',
    'const a = <div>{"·"}</div>;',
  ],
  invalid: [
    { code: 'const a = <div>Hello</div>;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <div>Ahoj světe</div>;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <div title="Close" />;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <div aria-label="Close" />;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <input placeholder="Find" />;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <img alt="Logo" />;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <div title={"Close"} />;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <div title={`Close`} />;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <div>{"Hello"}</div>;', errors: [{ messageId: 'text' }] },
    { code: 'const a = <>{`Hello`}</>;', errors: [{ messageId: 'text' }] },
    {
      code: 'const a = <div>One<b>Two</b></div>;',
      errors: [{ messageId: 'text' }, { messageId: 'text' }],
    },
  ],
});

tester.run('no-ui-literals (attribute option)', noUiLiterals, {
  valid: [{ code: 'const a = <div title="ok" />;', options: [{ attributes: ['aria-label'] }] }],
  invalid: [
    {
      code: 'const a = <div tooltip="Nope" />;',
      options: [{ attributes: ['tooltip'] }],
      errors: [{ messageId: 'text' }],
    },
  ],
});

tester.run('no-ui-literals (properties option)', noUiLiterals, {
  valid: [
    { code: 'const m = { label: t("x"), role: "copy" };', options: [{ properties: ['label'] }] },
    { code: 'const m = { label: "·" };', options: [{ properties: ['label'] }] },
    { code: 'const m = { [label]: "Computed" };', options: [{ properties: ['label'] }] },
    { code: 'const m = { other: "Text" };', options: [{ properties: ['label'] }] },
    { code: 'const m = { buttons: [t("a"), t("b")] };', options: [{ properties: ['buttons'] }] },
  ],
  invalid: [
    {
      code: 'const m = { label: "Quit" };',
      options: [{ properties: ['label'] }],
      errors: [{ messageId: 'text' }],
    },
    {
      code: 'const m = { "message": "Are you sure?" };',
      options: [{ properties: ['message'] }],
      errors: [{ messageId: 'text' }],
    },
    {
      code: 'const m = { buttons: ["OK", t("x"), "Cancel"] };',
      options: [{ properties: ['buttons'] }],
      errors: [{ messageId: 'text' }, { messageId: 'text' }],
    },
  ],
});
