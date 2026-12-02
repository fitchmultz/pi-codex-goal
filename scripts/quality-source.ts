import assert from "node:assert/strict";
import { dirname, posix } from "node:path";
import { parseSync, Visitor, type Program } from "oxc-parser";

/** Check actual comments and module boundaries, never string or documentation examples. */
export function checkSource(file: string, source: string): void {
  const parsed = parseSync(file, source);
  assert.deepEqual(parsed.errors, [], `${file}: parser errors`);
  for (const comment of parsed.comments) {
    const text = comment.value.trim();
    if (!/^(?:oxlint|eslint|@ts-)/.test(text)) {
      continue;
    }
    const location = `${file}:${source.slice(0, comment.start).split("\n").length}`;
    if (text === "@ts-check") {
      continue;
    }
    if (/\.test-d\.[cm]?ts$/.test(file) && /^@ts-expect-error\s+.{10,}$/.test(text)) {
      continue;
    }
    assert.fail(`${location}: unauthorized directive`);
  }
  checkImports(file, parsed.program);
}

function checkImports(file: string, program: Program): void {
  if (file.startsWith("test/")) {
    return;
  }
  const check = (specifier: string): void => {
    if (specifier.startsWith(".")) {
      const target = posix.normalize(posix.join(dirname(file), specifier));
      assert.ok(!target.startsWith("test/"), `${file}: production imports test-only ${target}`);
    }
  };
  new Visitor({
    ImportDeclaration(node) {
      check(node.source.value);
    },
    ExportNamedDeclaration(node) {
      if (node.source) {
        check(node.source.value);
      }
    },
    ExportAllDeclaration(node) {
      check(node.source.value);
    },
    ImportExpression(node) {
      if (node.source.type === "Literal" && typeof node.source.value === "string") {
        check(node.source.value);
      }
    },
    CallExpression(node) {
      const [argument] = node.arguments;
      if (
        node.callee.type === "Identifier" &&
        node.callee.name === "require" &&
        argument?.type === "Literal" &&
        typeof argument.value === "string"
      ) {
        check(argument.value);
      }
    },
  }).visit(program);
}
