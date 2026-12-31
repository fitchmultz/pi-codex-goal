import assert from "node:assert/strict";
import { test as nodeTest } from "node:test";
import { verifyWorkflowPins } from "../../scripts/lint-workflows.ts";

const current = "a".repeat(40);
const stale = "b".repeat(40);
const workflow = ".github/workflows/test.yml";
const qualification = ".github/workflows/release-qualification.yml";
const sharedPlan = `fitchmultz/.github/.github/workflows/plan.yml@${current}`;
const forwardedInput = "${{ inputs.automation-ref }}";
const planOutput = "${{ needs.plan.outputs.automation-ref }}";
const requiredInput = `on:
  workflow_call:
    inputs:
      automation-ref: { required: true, type: string }
`;
const optionalInput = `on:
  workflow_call:
    inputs:
      automation-ref: { type: string, default: '' }
`;

function checkout(ref?: string, repository = '"  FitchMultz/.GitHub  "'): string {
  return `jobs:
  test:
    steps:
      - uses: Actions/Checkout@${current}
        with:
          Repository: ${repository}${ref === undefined ? "" : `\n          Ref: ${ref}`}
`;
}

nodeTest("shared workflows and checkouts must use the same reviewed commit across files", () => {
  const verify = (workflowRef: string, checkoutRef: string) =>
    verifyWorkflowPins([
      [".github/workflows/npm-version.yml", `jobs: { plan: { uses: ${sharedPlan} } }`],
      [
        ".github/workflows/npm-release.yml",
        `jobs: { release: { uses: FitchMultz/.GitHub/.github/workflows/release.yml@${workflowRef} } }`,
      ],
      [workflow, checkout(checkoutRef)],
    ]);
  assert.deepEqual(verify(current, current), []);
  for (const errors of [verify(current, stale), verify(stale, current)]) {
    assert.equal(errors.length, 1, errors.join("\n"));
    assert.match(errors.join("\n"), /shared.*refs must use the same commit SHA/i);
    assert.ok(errors.join("\n").includes(stale));
  }
});

nodeTest("shared checkout refs must be explicit, immutable, or supplied by the workflow", () => {
  const verify = (source: string) => verifyWorkflowPins([[workflow, source]]).join("\n");
  for (const ref of [
    undefined,
    "main",
    "a".repeat(39),
    "A".repeat(40),
    "${{ inputs.automation-ref || github.sha }}",
  ]) {
    assert.match(verify(checkout(ref)), /checkout ref.*lowercase commit SHA/);
  }
  assert.match(
    verify(optionalInput + checkout(forwardedInput)),
    /checkout ref.*required workflow_call input/,
  );
  assert.equal(verify(requiredInput + checkout(forwardedInput)), "");
  assert.equal(verify(checkout("${{ needs.resolve.outputs.automation-ref }}")), "");
  assert.equal(verify(checkout("main", "third-party/project")), "");
});

nodeTest("reusable workflow callers cannot pass a stale or unreviewed automation ref", () => {
  const local = `./${qualification}`;
  const shared = `FitchMultz/.GitHub/.github/workflows/qualify.yml@${current}`;
  const verify = (target: string, ref: string, inputs = optionalInput) =>
    verifyWorkflowPins([
      [
        workflow,
        `${inputs}jobs:
  plan: { uses: ${sharedPlan} }
  qualify:
    needs: plan
    uses: ${target}
    with:
      AUTOMATION-REF: ${ref}
`,
      ],
      [qualification, requiredInput + checkout(forwardedInput)],
    ]);

  for (const target of [local, shared]) {
    const errors = verify(target, stale).join("\n");
    assert.match(errors, /refs must use the same commit SHA/);
    assert.ok(errors.includes(stale));
  }
  assert.deepEqual(verify(local, current), []);
  assert.deepEqual(verify(local, planOutput), []);
  assert.match(verify(shared, "main").join("\n"), /automation-ref.*lowercase commit SHA/);
  assert.match(verify(local, forwardedInput).join("\n"), /required workflow_call input/);
  assert.deepEqual(verify(local, forwardedInput, requiredInput), []);
  assert.deepEqual(verify(shared, forwardedInput), []);
  assert.deepEqual(
    verify(`third-party/project/.github/workflows/qualify.yml@${current}`, "main"),
    [],
  );
});
