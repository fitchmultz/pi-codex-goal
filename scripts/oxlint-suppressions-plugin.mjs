import { posix, relative, resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dirname, "..");
/** @type {ReadonlySet<string>} */
const SELF_TARGETS = Object.freeze(
  new Set([
    "repo-policy/no-disables",
    "repo-policy/no-test-imports",
    "repo-policy",
    "repo-policy/*",
    "*",
  ]),
);
const JS_FILE = /\.[cm]?jsx?$/iu;
const NO_CHECK = /^\/?[^\S\r\n\u2028\u2029]*@ts-nocheck(?![a-z-])/iu;
const NATIVE_NO_CHECK = /^[^\S\r\n\u2028\u2029\uFEFF]*@ts-nocheck/u;
const LINE_ESCAPE = /^(\/*[^\S\r\n\u2028\u2029]*)@ts-(?:ignore|expect-error)/u;
const BLOCK_ESCAPE = /^([\s/*]*)@ts-(?:ignore|expect-error)/u;
const LINE_BREAK = /[\r\n\u2028\u2029]/u;
const UNICODE_BLOCK_ESCAPE =
  /[\u2028\u2029][^\S\r\n\u2028\u2029]*[/*]*[^\S\r\n\u2028\u2029]*@ts-(?:ignore|expect-error)[^\r\n\u2028\u2029]*$/u;

/**
 * @param {import("@oxlint/plugins").Comment} comment
 * @param {boolean} js
 * @returns {boolean}
 */
function hasLineEscape(comment, js) {
  const line = comment.type === "Line";
  if (!line && UNICODE_BLOCK_ESCAPE.test(comment.value)) {
    return true;
  }
  const pattern = line ? LINE_ESCAPE : BLOCK_ESCAPE;
  const lines = line ? [comment.value] : comment.value.split(LINE_BREAK);
  return lines.some((text) => {
    const prefix = pattern.exec(text)?.[1];
    return prefix !== undefined && (js || prefix.includes("\uFEFF"));
  });
}

/**
 * @param {import("@oxlint/plugins").Context} context
 * @returns {void}
 */
function checkCompilerComments(context) {
  // Native ban-ts-comment handles ordinary TypeScript directives and test
  // descriptions. It misses mixed-case and triple-slash file pragmas, U+FEFF
  // prefixes, Unicode line breaks in blocks, and checked JavaScript directives.
  const js = JS_FILE.test(context.filename);
  const firstStatement = context.sourceCode.ast.body[0];
  for (const comment of context.sourceCode.getAllComments()) {
    const missedFilePragma =
      comment.type === "Line" &&
      (firstStatement === undefined || comment.range[0] < firstStatement.range[0]) &&
      NO_CHECK.test(comment.value) &&
      (js || !NATIVE_NO_CHECK.test(comment.value));
    if (missedFilePragma || hasLineEscape(comment, js)) {
      context.report({
        node: comment,
        message: "TypeScript suppression comments are forbidden here.",
      });
    }
  }
}

/** @type {import("@oxlint/plugins").Plugin} */
const plugin = {
  meta: { name: "repo-policy" },
  rules: {
    "no-disables": {
      create(context) {
        return {
          Program() {
            checkCompilerComments(context);
            const { directives, problems } = context.sourceCode.getDisableDirectives();
            for (const problem of problems) {
              throw new Error(`${problem.message} (${context.filename})`);
            }
            for (const { node, value } of directives) {
              const rules = value.split(/[,\s]+/).filter(Boolean);
              // These directives could suppress the diagnostic from this rule itself.
              if (rules.length === 0 || rules.some((rule) => SELF_TARGETS.has(rule))) {
                throw new Error(`Blanket or self-targeted lint directive in ${context.filename}`);
              }
              context.report({
                node,
                message: "Inline lint directives are forbidden in this repository.",
              });
            }
          },
        };
      },
    },
    "no-test-imports": {
      create(context) {
        const file = relative(REPO_ROOT, resolve(context.cwd, context.filename)).replaceAll(
          "\\",
          "/",
        );
        if (file === "test" || file.startsWith("test/")) {
          return {};
        }
        const dir = posix.dirname(file);
        /**
         * @param {import("@oxlint/plugins").Ranged} node
         * @param {string} specifier
         */
        const checkSpecifier = (node, specifier) => {
          if (!specifier.startsWith(".")) {
            return;
          }
          const target = posix.normalize(posix.join(dir, specifier));
          if (target === "test" || target.startsWith("test/")) {
            context.report({
              node,
              message: `Production or script source cannot import test-only path "${target}".`,
            });
          }
        };
        return {
          ImportDeclaration(node) {
            checkSpecifier(node.source, node.source.value);
          },
          ExportNamedDeclaration(node) {
            if (node.source) {
              checkSpecifier(node.source, node.source.value);
            }
          },
          ExportAllDeclaration(node) {
            checkSpecifier(node.source, node.source.value);
          },
          ImportExpression(node) {
            if (node.source.type === "Literal" && typeof node.source.value === "string") {
              checkSpecifier(node.source, node.source.value);
            }
          },
          TSExternalModuleReference(node) {
            checkSpecifier(node.expression, node.expression.value);
          },
        };
      },
    },
  },
};

export default plugin;
