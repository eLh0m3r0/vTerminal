/**
 * vterm/no-ui-literals — blocks hard-coded user-visible strings (SPEC §8: everything goes
 * through i18n). Reported:
 *  - JSX text containing a letter, and string literals rendered as JSX children;
 *  - string literals in user-visible JSX attributes (title, aria-label, placeholder, alt, ...);
 *  - string literals in object properties that Electron shows to the user (menu `label`,
 *    dialog `message`/`detail`/`buttons`, ...), enabled with the `properties` option.
 * Only strings containing a letter are reported, so symbols like "·" or "×" stay allowed.
 */
const LETTER = /\p{L}/u;

const DEFAULT_ATTRIBUTES = [
  'title',
  'alt',
  'placeholder',
  'label',
  'aria-label',
  'aria-description',
  'aria-placeholder',
  'aria-roledescription',
  'aria-valuetext',
];

function literalText(node) {
  if (!node) return null;
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
  if (node.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis.map((q) => q.value.cooked ?? '').join('');
  }
  return null;
}

/** @type {import('eslint').Rule.RuleModule} */
export const noUiLiterals = {
  meta: {
    type: 'problem',
    docs: { description: 'Disallow hard-coded user-visible strings; use i18n keys.' },
    schema: [
      {
        type: 'object',
        properties: {
          attributes: { type: 'array', items: { type: 'string' } },
          properties: { type: 'array', items: { type: 'string' } },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      text: 'User-visible text "{{text}}" must come from i18n (t(...)).',
    },
  },
  create(context) {
    const options = context.options[0] ?? {};
    const attributes = new Set(options.attributes ?? DEFAULT_ATTRIBUTES);
    const properties = new Set(options.properties ?? []);

    function check(node, text) {
      if (text !== null && LETTER.test(text)) {
        context.report({ node, messageId: 'text', data: { text: text.trim().slice(0, 40) } });
      }
    }

    return {
      JSXText(node) {
        check(node, node.value);
      },
      JSXExpressionContainer(node) {
        if (node.parent?.type === 'JSXElement' || node.parent?.type === 'JSXFragment') {
          check(node, literalText(node.expression));
        }
      },
      JSXAttribute(node) {
        const name = node.name.type === 'JSXIdentifier' ? node.name.name : null;
        if (!name || !attributes.has(name) || !node.value) return;
        if (node.value.type === 'Literal') check(node.value, literalText(node.value));
        else if (node.value.type === 'JSXExpressionContainer') {
          check(node.value, literalText(node.value.expression));
        }
      },
      Property(node) {
        if (properties.size === 0 || node.computed) return;
        const key = node.key.type === 'Identifier' ? node.key.name : literalText(node.key);
        if (!key || !properties.has(key)) return;
        if (node.value.type === 'ArrayExpression') {
          for (const element of node.value.elements) check(element ?? node, literalText(element));
        } else {
          check(node.value, literalText(node.value));
        }
      },
    };
  },
};

export default {
  meta: { name: 'eslint-plugin-vterm' },
  rules: { 'no-ui-literals': noUiLiterals },
};
