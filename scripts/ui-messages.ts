import MagicString from 'magic-string';
import ts from 'typescript-api';
import type { Plugin } from 'vite';

// Only display positions owned by a component. In particular, never translate
// an arbitrary prop value, an identifier, or the result of an expression.
const displayAttribute =
  /^(?:aria-label|aria-description|aria-valuetext|alt|title|subtitle|caption|description|placeholder|tooltip|heading|hint|emptyText|startBlockedReason|startUnavailableReason|message|emptyMessage|label|[a-zA-Z]+(?:Label|Title|Placeholder|Description|Tooltip|Hint|Message))$/;
const excludedTags = new Set([
  'code',
  'pre',
  'kbd',
  'samp',
  'script',
  'style',
  'svg',
]);
const literalEntity: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  '#39': "'",
};

function skipElement(element: ts.JsxOpeningLikeElement) {
  const tag = element.tagName.getText();
  if (excludedTags.has(tag)) return true;
  const attrs = element.attributes.properties.filter(ts.isJsxAttribute);
  if (
    tag === 'option' &&
    !attrs.some((attr) => attr.name.getText() === 'value')
  )
    return true;
  return attrs.some(
    (attr) =>
      attr.name.getText() === 'lang' ||
      (attr.name.getText() === 'translate' &&
        attr.initializer &&
        ts.isStringLiteral(attr.initializer) &&
        attr.initializer.text === 'no'),
  );
}

function componentBody(node: ts.Node) {
  if (
    !ts.isFunctionDeclaration(node) &&
    !ts.isArrowFunction(node) &&
    !ts.isFunctionExpression(node)
  )
    return;
  let owner: ts.Node = node;
  while (
    ts.isCallExpression(owner.parent) &&
    /^(React\.)?(memo|forwardRef)$/.test(owner.parent.expression.getText())
  )
    owner = owner.parent;
  const name =
    (!ts.isArrowFunction(node) && node.name) ||
    (ts.isVariableDeclaration(owner.parent) ? owner.parent.name : undefined);
  if (name && ts.isIdentifier(name) && /^(?:[A-Z]|use[A-Z])/.test(name.text))
    return node.body;
}

// JSX trims indentation, but spaces next to inline elements belong to the message.
function jsxText(text: string) {
  return text
    .split(/\r\n|\r|\n/)
    .map((line, i, lines) => {
      let value = line.replace(/\t/g, ' ');
      if (i) value = value.trimStart();
      if (i < lines.length - 1) value = value.trimEnd();
      return value;
    })
    .filter(Boolean)
    .join(' ');
}

function readable(key: string) {
  // An editor's hint can be a configuration example, environment variable,
  // file name or host. Keep those literal even when the field label changes.
  if (
    /^(?:\{\s*"|\[\s*[{"]|[A-Z][A-Z0-9]*_[A-Z0-9_]+$|[\w-]+(?:\.[\w-]+)+$)/.test(
      key,
    )
  )
    return false;
  return (
    /[a-zA-Z]{2}/.test(key) &&
    !/^(?:https?:|[./#@]|[a-z0-9]+[-_][a-z0-9_-]+$)|\w+:\/\/|(?:^| )--\w|&(?:\w+|#\d+);/.test(
      key,
    )
  );
}

/** The inventory and the Vite transform share exactly the same extraction rules. */
export function compileUiMessages(
  source: string,
  id: string,
  collect?: (key: string) => void,
  sourceMap = false,
) {
  if (
    source.includes('__stationText') ||
    source.includes('__useStationMessages')
  ) {
    throw new Error(`Reserved translation identifier in ${id}`);
  }
  const tree = ts.createSourceFile(
    id,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const out = new MagicString(source);
  const owners = new Set<ts.ConciseBody>();
  const deps = new Set<ts.ArrayLiteralExpression>();
  const textElements = new Set<ts.JsxOpeningElement>();
  const message = '__stationText';

  function mark(node: ts.Node, body: ts.ConciseBody, key: string) {
    owners.add(body);
    collect?.(key);
    // A whole sentence in a JSX expression also needs its own direction.
    // Only direct children qualify. An attribute never sets the text direction.
    const child = ts.isJsxExpression(node.parent) ? node.parent : node;
    if (
      (ts.isJsxText(child) || ts.isJsxExpression(child)) &&
      ts.isJsxElement(child.parent)
    ) {
      const opening = child.parent.openingElement;
      if (
        /^(p|h[1-6]|legend|summary|dt|dd|th|label|span)$/.test(
          opening.tagName.getText(),
        ) &&
        !opening.attributes.properties.some(
          (attr) =>
            ts.isJsxSpreadAttribute(attr) || attr.name.getText() === 'dir',
        )
      )
        textElements.add(opening);
    }
    for (
      let parent = node.parent;
      parent && parent !== body;
      parent = parent.parent
    ) {
      if (
        !ts.isCallExpression(parent) ||
        !/^(React\.)?use(Memo|Callback)$/.test(parent.expression.getText())
      )
        continue;
      const dependencies = parent.arguments[1];
      if (dependencies && ts.isArrayLiteralExpression(dependencies))
        deps.add(dependencies);
    }
  }
  function literal(
    node: ts.Node,
    body: ts.ConciseBody,
    value: string,
    jsx: boolean,
  ) {
    const text = jsx
      ? value.replace(
          /&(amp|lt|gt|quot|apos|#39);/g,
          (_, name) => literalEntity[name],
        )
      : value;
    const key = text.trim();
    if (!readable(key)) return;
    const leading = text.slice(0, text.indexOf(key));
    const trailing = text.slice(leading.length + key.length);
    const pieces = [
      leading && JSON.stringify(leading),
      `${message}(${JSON.stringify(key)})`,
      trailing && JSON.stringify(trailing),
    ].filter(Boolean);
    const result = pieces.join('+');
    out.overwrite(
      ts.isJsxText(node) ? node.pos : node.getStart(),
      node.end,
      jsx ? `{${result}}` : result,
    );
    mark(node, body, key);
  }
  function templateKey(node: ts.TemplateExpression) {
    return node.templateSpans.reduce(
      (key, span, i) => `${key}{${i}}${span.literal.text}`,
      node.head.text,
    );
  }
  function expression(node: ts.Expression, body: ts.ConciseBody) {
    if (ts.isStringLiteralLike(node)) literal(node, body, node.text, false);
    else if (ts.isParenthesizedExpression(node))
      expression(node.expression, body);
    else if (ts.isConditionalExpression(node)) {
      expression(node.whenTrue, body);
      expression(node.whenFalse, body);
    } else if (
      ts.isBinaryExpression(node) &&
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
        ts.SyntaxKind.QuestionQuestionToken,
      ].includes(node.operatorToken.kind)
    ) {
      expression(node.right, body);
    } else if (ts.isTemplateExpression(node)) {
      const parts = [
        node.head.text,
        ...node.templateSpans.map((s) => s.literal.text),
      ];
      if (parts.some((part) => /[{}\n]/.test(part))) return;
      const key = templateKey(node);
      if (!readable(key)) return;
      // Some older count phrases interpolate an English plural suffix. Treat
      // that branch as part of the source phrase, never as user data.
      const suffix = node.templateSpans.findIndex(
        ({ expression }) =>
          ts.isConditionalExpression(expression) &&
          ts.isStringLiteralLike(expression.whenTrue) &&
          ts.isStringLiteralLike(expression.whenFalse) &&
          [expression.whenTrue.text, expression.whenFalse.text]
            .sort()
            .join('|') === '|s',
      );
      if (suffix >= 0) {
        out.appendLeft(node.getStart(), `${message}.withSuffix(${suffix})`);
        mark(node, body, key.replace(`{${suffix}}`, ''));
        collect?.(key.replace(`{${suffix}}`, 's'));
      } else {
        out.appendLeft(node.getStart(), message);
        mark(node, body, key);
      }
    }
  }
  function visit(node: ts.Node, enclosing?: ts.ConciseBody) {
    if (
      collect &&
      (ts.isCallExpression(node) || ts.isTaggedTemplateExpression(node))
    ) {
      const callee = ts.isCallExpression(node) ? node.expression : node.tag;
      if (
        callee.getText() === 'text' &&
        (source.includes('useUiMessages(') || source.includes('useUiLabels('))
      ) {
        const arg = ts.isCallExpression(node)
          ? node.arguments[0]
          : node.template;
        if (arg && ts.isStringLiteralLike(arg)) collect(arg.text);
        if (arg && ts.isTemplateExpression(arg)) collect(templateKey(arg));
      }
    }
    if (ts.isJsxElement(node)) {
      if (skipElement(node.openingElement)) return;
      // Translate the accessible name and hint, never the initial draft.
      if (node.openingElement.tagName.getText() === 'textarea') {
        visit(node.openingElement, enclosing);
        return;
      }
    }
    if (ts.isJsxSelfClosingElement(node) && skipElement(node)) return;
    const body = componentBody(node) ?? enclosing;
    if (body && node.pos >= body.pos) {
      if (ts.isJsxText(node)) literal(node, body, jsxText(node.text), true);
      if (
        ts.isCallExpression(node) &&
        node.arguments[0] &&
        /^(?:toast|toastStore\.show|showToast|setError|setNotice|setStatusMessage|alert|confirm)$/.test(
          node.expression.getText(),
        )
      ) {
        const value = node.arguments[0];
        // Error setters can store a state discriminator used by the retry UI.
        if (
          node.expression.getText() !== 'setError' ||
          !ts.isStringLiteralLike(value) ||
          !/^[a-z][a-z0-9_-]*$/.test(value.text)
        ) {
          expression(value, body);
        }
      }
      if (
        ts.isJsxExpression(node) &&
        node.expression &&
        !ts.isJsxAttribute(node.parent)
      )
        expression(node.expression, body);
      if (
        ts.isJsxAttribute(node) &&
        displayAttribute.test(node.name.getText())
      ) {
        const attr = node.initializer;
        if (attr && ts.isStringLiteral(attr))
          literal(attr, body, attr.text, true);
        if (attr && ts.isJsxExpression(attr) && attr.expression)
          expression(attr.expression, body);
      }
    }
    ts.forEachChild(node, (child) => visit(child, body));
  }
  visit(tree);
  if (!owners.size) return null;
  for (const body of owners) {
    const hook = `const ${message}=__useStationMessages();`;
    if (ts.isBlock(body)) out.appendLeft(body.getStart() + 1, hook);
    else {
      out.prependRight(body.getStart(), `{${hook}return (`);
      out.appendLeft(body.end, ');}');
    }
  }
  for (const tag of textElements)
    out.appendLeft(tag.tagName.end, ` dir={${message}.direction}`);
  for (const arr of deps) out.appendLeft(arr.getStart() + 1, `${message},`);
  // The alias resolves in the transformed UI module. Vite's Node-side
  // configuration only needs the specifier to generate that import.
  const runtimeModule = '@/i18n/UiMessages';
  out.prepend(
    `import {useUiMessages as __useStationMessages} from ${JSON.stringify(runtimeModule)};\n`,
  );
  return {
    code: out.toString(),
    map: sourceMap
      ? out.generateMap({
          hires: 'boundary',
          source: id,
          includeContent: true,
        })
      : null,
  };
}

export function isUiMessageSource(relative: string) {
  return (
    /^(?:src-ui|packages\/(?:connect|basis-pane|board-pane|sdk))\/src\/.*\.tsx$/.test(
      relative,
    ) &&
    !/\/(?:node_modules|__[^/]+__|i18n|fixtures|dev)\/|\.(?:test|stories)\.|storyboard/.test(
      relative,
    )
  );
}

export function uiMessages(root: string) {
  let sourceMap = false;
  const prefix = `${root.replaceAll('\\', '/')}/`;
  return {
    name: 'station-ui-messages',
    enforce: 'pre',
    configResolved(config) {
      // Rollup retains decoded maps through chunk rendering, even when
      // the build emits none. Keep them for development and profiling.
      sourceMap = config.command === 'serve' || Boolean(config.build.sourcemap);
    },
    transform(this: void, source, id) {
      if (!id.startsWith(prefix)) return;
      const relative = id.slice(prefix.length);
      if (!isUiMessageSource(relative)) return;
      return compileUiMessages(source, id, undefined, sourceMap);
    },
  } satisfies Plugin;
}
