const SELF_TARGETS = new Set(["repo-policy/no-disables", "repo-policy", "repo-policy/*", "*"]);

/** @type {import("@oxlint/plugins").Plugin} */
const plugin = {
  meta: { name: "repo-policy" },
  rules: {
    "no-disables": {
      create(context) {
        return {
          Program() {
            const { directives, problems } = context.sourceCode.getDisableDirectives();
            for (const problem of problems) {
              throw new Error(`${problem.message} (${context.filename})`);
            }
            for (const { node, value } of directives) {
              const rules = value
                .split(",")
                .map((rule) => rule.trim())
                .filter(Boolean);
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
  },
};

export default plugin;
