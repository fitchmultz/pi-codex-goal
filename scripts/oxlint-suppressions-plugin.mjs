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
const JS_FILE = /\.[cm]?jsx?$/i;
const NO_CHECK = /(?:^|[\r\n])[\s/*]*@ts-nocheck/i;
const JS_LINE_ESCAPE = /(?:^|[\r\n])[\s/*]*@ts-(?:ignore|expect-error)/;

/**
 * @param {import("@oxlint/plugins").Context} context
 * @returns {void}
 */
function checkCompilerComments(context) {
  // TypeScript recognizes mixed-case file pragmas. Native ban-ts-comment
  // matches lowercase only and does not run on checked JavaScript.
  const js = JS_FILE.test(context.filename);
  for (const comment of context.sourceCode.getAllComments()) {
    if (NO_CHECK.test(comment.value) || (js && JS_LINE_ESCAPE.test(comment.value))) {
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
