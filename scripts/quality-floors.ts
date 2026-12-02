import { isRecord } from "../src/validation.ts";

export type OptionCheck = (value: unknown) => boolean;

export type ObjectFloor = {
  readonly kind: "object";
  readonly required: Record<string, OptionCheck>;
  readonly optional?: Record<string, OptionCheck>;
  readonly extraCheck?: (options: Record<string, unknown>) => boolean;
};

export type PositionalFloor = {
  readonly kind: "positional";
  readonly values: readonly string[];
  readonly secondOption?: OptionCheck;
};

export type RuleFloor = { readonly kind: "error-only" } | PositionalFloor | ObjectFloor;

export const ERROR_ONLY: RuleFloor = { kind: "error-only" };

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && !Array.isArray(value);
}

export function hasOnlyKeys(options: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(options).every((key) => allowed.includes(key));
}

const isFalse: OptionCheck = (value) => value === false;
const isTrue: OptionCheck = (value) => value === true;
const isBoolean: OptionCheck = (value) => typeof value === "boolean";
const isEmptyArray: OptionCheck = (value) => Array.isArray(value) && value.length === 0;

function isOneOf(...allowed: readonly unknown[]): OptionCheck {
  return (value) => allowed.includes(value);
}

function isMinNumber(minimum: number): OptionCheck {
  return (value) => typeof value === "number" && Number.isFinite(value) && value >= minimum;
}

function isValidVoidGeneric(value: unknown): boolean {
  return (
    typeof value === "boolean" ||
    (Array.isArray(value) && value.every((item) => typeof item === "string"))
  );
}

function isMisusedConditionals(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    hasOnlyKeys(value, ["flagUnions"]) &&
    (value.flagUnions === "strict" || value.flagUnions === "all")
  );
}

function isMisusedVoidReturn(value: unknown): boolean {
  return (
    value === true || (isPlainObject(value) && Object.values(value).every((flag) => flag === true))
  );
}

function objectFloor(
  required: Record<string, OptionCheck>,
  optional?: Record<string, OptionCheck>,
  extraCheck?: (options: Record<string, unknown>) => boolean,
): ObjectFloor {
  return {
    kind: "object",
    required,
    ...(optional === undefined ? {} : { optional }),
    ...(extraCheck === undefined ? {} : { extraCheck }),
  };
}

function floatingPromisesFloor(allowForKnownSafeCalls: OptionCheck): ObjectFloor {
  return objectFloor({
    checkThenables: isTrue,
    ignoreIIFE: isFalse,
    ignoreVoid: isFalse,
    allowForKnownSafeCalls,
    allowForKnownSafePromises: isEmptyArray,
  });
}

function noParamReassignFloor(ignorePropertyModificationsFor: OptionCheck): ObjectFloor {
  return objectFloor({
    props: isTrue,
    ignorePropertyModificationsFor,
    ignorePropertyModificationsForRegex: isEmptyArray,
  });
}

function isReviewedNodeTestSafeCall(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 1 || !isPlainObject(value[0])) {
    return false;
  }
  const call = value[0];
  return (
    hasOnlyKeys(call, ["from", "package", "name"]) &&
    call.from === "package" &&
    call.package === "node:test" &&
    Array.isArray(call.name) &&
    call.name.length === 1 &&
    call.name[0] === "nodeTest"
  );
}

function isCompactionIgnoreParam(value: unknown): boolean {
  return Array.isArray(value) && value.length === 1 && value[0] === "preparation";
}

export const REVIEWED_NODE_TEST_FLOATING_PROMISES_FLOOR: ObjectFloor = floatingPromisesFloor(
  (value) => isEmptyArray(value) || isReviewedNodeTestSafeCall(value),
);

export const REVIEWED_COMPACTION_NO_PARAM_REASSIGN_FLOOR: ObjectFloor = noParamReassignFloor(
  (value) => isEmptyArray(value) || isCompactionIgnoreParam(value),
);

export const REQUIRED_APPENDIX_A_RULES: Record<string, RuleFloor> = {
  "array-callback-return": ERROR_ONLY,
  "typescript/no-explicit-any": objectFloor({
    fixToUnknown: isBoolean,
    ignoreRestArgs: isFalse,
  }),
  "typescript/no-non-null-assertion": ERROR_ONLY,
  "typescript/no-unsafe-type-assertion": ERROR_ONLY,
  "typescript/no-unnecessary-type-assertion": objectFloor(
    { checkLiteralConstAssertions: isTrue },
    { typesToIgnore: isEmptyArray },
  ),
  "typescript/consistent-type-assertions": objectFloor(
    { assertionStyle: isOneOf("as", "never") },
    {
      objectLiteralTypeAssertions: isOneOf("never"),
      arrayLiteralTypeAssertions: isOneOf("never"),
    },
    (options) =>
      options.assertionStyle === "never" ||
      (options.objectLiteralTypeAssertions === "never" &&
        options.arrayLiteralTypeAssertions === "never"),
  ),
  "typescript/no-unsafe-argument": ERROR_ONLY,
  "typescript/no-unsafe-assignment": ERROR_ONLY,
  "typescript/no-unsafe-call": ERROR_ONLY,
  "typescript/no-unsafe-member-access": ERROR_ONLY,
  "typescript/no-unsafe-return": ERROR_ONLY,
  "typescript/no-empty-object-type": ERROR_ONLY,
  "typescript/no-unsafe-function-type": ERROR_ONLY,
  "typescript/no-wrapper-object-types": ERROR_ONLY,
  "typescript/no-invalid-void-type": objectFloor({
    allowAsThisParameter: isBoolean,
    allowInGenericTypeArguments: isValidVoidGeneric,
  }),
  "typescript/no-unnecessary-type-parameters": ERROR_ONLY,
  "typescript/no-deprecated": ERROR_ONLY,
  "typescript/no-duplicate-type-constituents": ERROR_ONLY,
  "typescript/no-redundant-type-constituents": ERROR_ONLY,
  "typescript/unbound-method": ERROR_ONLY,
  "typescript/no-misused-spread": ERROR_ONLY,
  "typescript/no-for-in-array": ERROR_ONLY,
  "typescript/require-array-sort-compare": ERROR_ONLY,
  "typescript/ban-ts-comment": objectFloor(
    {
      "ts-check": isBoolean,
      "ts-expect-error": isTrue,
      "ts-ignore": isTrue,
      "ts-nocheck": isTrue,
    },
    { minimumDescriptionLength: isMinNumber(10) },
  ),
  "typescript/strict-boolean-expressions": objectFloor(
    {
      allowAny: isFalse,
      allowNullableBoolean: isFalse,
      allowNullableEnum: isFalse,
      allowNullableNumber: isFalse,
      allowNullableObject: isBoolean,
      allowNullableString: isFalse,
      allowNumber: isFalse,
      allowString: isFalse,
    },
    { allowRuleToRunWithoutStrictNullChecksIKnowWhatIAmDoing: isFalse },
  ),
  "typescript/no-unnecessary-condition": objectFloor(
    {
      checkTypePredicates: isBoolean,
      allowConstantLoopConditions: isOneOf("only-allowed-literals", "never", false),
    },
    { allowRuleToRunWithoutStrictNullChecksIKnowWhatIAmDoing: isFalse },
  ),
  "typescript/switch-exhaustiveness-check": objectFloor(
    { considerDefaultExhaustiveForUnions: isFalse },
    {
      allowDefaultCaseForExhaustiveSwitch: isFalse,
      requireDefaultForNonUnion: isBoolean,
    },
  ),
  eqeqeq: {
    kind: "positional",
    values: ["always"],
    secondOption: (value) =>
      isPlainObject(value) && hasOnlyKeys(value, ["null"]) && value.null === "always",
  },
  "no-implicit-coercion": ERROR_ONLY,
  "typescript/restrict-plus-operands": objectFloor({
    allowAny: isFalse,
    allowBoolean: isFalse,
    allowNullish: isFalse,
    allowNumberAndString: isFalse,
    allowRegExp: isFalse,
    skipCompoundAssignments: isFalse,
  }),
  "typescript/restrict-template-expressions": objectFloor(
    {
      allowAny: isFalse,
      allowArray: isFalse,
      allowBoolean: isBoolean,
      allowNever: isFalse,
      allowNullish: isFalse,
      allowNumber: isBoolean,
      allowRegExp: isFalse,
    },
    { allow: isEmptyArray },
  ),
  "typescript/no-base-to-string": objectFloor(
    { checkUnknown: isBoolean },
    { ignoredTypeNames: isEmptyArray },
  ),
  "typescript/no-floating-promises": floatingPromisesFloor(isEmptyArray),
  "typescript/no-misused-promises": objectFloor(
    { checksConditionals: isMisusedConditionals },
    {
      checksSpreads: isTrue,
      checksVoidReturn: isMisusedVoidReturn,
    },
  ),
  "typescript/await-thenable": ERROR_ONLY,
  "typescript/return-await": {
    kind: "positional",
    values: ["error-handling-correctness-only", "always"],
  },
  "typescript/no-confusing-void-expression": objectFloor({
    ignoreArrowShorthand: isBoolean,
    ignoreVoidOperator: isFalse,
    ignoreVoidReturningFunctions: isFalse,
  }),
  "typescript/no-meaningless-void-operator": ERROR_ONLY,
  "promise/always-return": objectFloor({
    ignoreLastCallback: isBoolean,
    ignoreAssignmentVariable: isEmptyArray,
  }),
  "promise/catch-or-return": ERROR_ONLY,
  "no-async-promise-executor": ERROR_ONLY,
  "no-promise-executor-return": ERROR_ONLY,
  "typescript/only-throw-error": objectFloor(
    {
      allowThrowingAny: isFalse,
      allowThrowingUnknown: isFalse,
      allowRethrowing: isBoolean,
    },
    { allow: isEmptyArray },
  ),
  "typescript/use-unknown-in-catch-callback-variable": ERROR_ONLY,
  "typescript/prefer-promise-reject-errors": objectFloor(
    {
      allowEmptyReject: isFalse,
      allowThrowingAny: isFalse,
      allowThrowingUnknown: isBoolean,
    },
    { allow: isEmptyArray },
  ),
  "no-useless-catch": ERROR_ONLY,
  "no-param-reassign": noParamReassignFloor(isEmptyArray),
  "typescript/prefer-readonly": ERROR_ONLY,
  "typescript/explicit-module-boundary-types": ERROR_ONLY,
  "typescript/method-signature-style": { kind: "positional", values: ["property"] },
  "typescript/consistent-type-imports": objectFloor({
    prefer: isOneOf("type-imports"),
    fixStyle: isOneOf("inline-type-imports", "separate-type-imports"),
    disallowTypeAnnotations: isTrue,
  }),
  "typescript/consistent-type-exports": ERROR_ONLY,
  "typescript/no-import-type-side-effects": ERROR_ONLY,
  "import/no-cycle": objectFloor({
    ignoreTypes: isFalse,
    ignoreExternal: isBoolean,
    allowUnsafeDynamicCyclicDependency: isFalse,
  }),
  "import/no-self-import": ERROR_ONLY,
  "import/no-duplicates": objectFloor({ preferInline: isTrue }, { considerQueryString: isBoolean }),
  "import/no-mutable-exports": ERROR_ONLY,
  curly: { kind: "positional", values: ["all"] },
  "no-var": ERROR_ONLY,
  "prefer-const": ERROR_ONLY,
  "no-nested-ternary": ERROR_ONLY,
  "no-return-assign": { kind: "positional", values: ["always"] },
  "no-sequences": ERROR_ONLY,
  "no-multi-assign": ERROR_ONLY,
  "no-else-return": ERROR_ONLY,
  "no-eval": ERROR_ONLY,
  "no-implied-eval": ERROR_ONLY,
  "no-new-func": ERROR_ONLY,
  "no-with": ERROR_ONLY,
  "no-debugger": ERROR_ONLY,
  "no-empty": objectFloor({ allowEmptyCatch: isFalse }, { allowEmptyMethods: isFalse }),
  "no-empty-function": ERROR_ONLY,
  "unicorn/no-useless-undefined": objectFloor({
    checkArguments: isBoolean,
    checkArrowFunctionBody: isBoolean,
  }),
  "unicorn/no-abusive-eslint-disable": ERROR_ONLY,
};

function hasRequiredOptions(
  options: Record<string, unknown>,
  required: Record<string, OptionCheck>,
): boolean {
  for (const [key, check] of Object.entries(required)) {
    if (!Object.hasOwn(options, key) || !check(options[key])) {
      return false;
    }
  }
  return true;
}

function hasValidOptionValues(options: Record<string, unknown>, floor: ObjectFloor): boolean {
  for (const [key, value] of Object.entries(options)) {
    const check = floor.required[key] ?? floor.optional?.[key];
    if (check === undefined || !check(value)) {
      return false;
    }
  }
  return true;
}

export function matchesObjectFloor(entry: unknown, floor: ObjectFloor): boolean {
  if (!Array.isArray(entry) || entry.length !== 2 || !isPlainObject(entry[1])) {
    return false;
  }
  const options = entry[1];
  return (
    hasRequiredOptions(options, floor.required) &&
    hasValidOptionValues(options, floor) &&
    (floor.extraCheck === undefined || floor.extraCheck(options))
  );
}

function matchesPositionalFloor(entry: unknown, floor: PositionalFloor): boolean {
  if (!Array.isArray(entry) || typeof entry[1] !== "string" || !floor.values.includes(entry[1])) {
    return false;
  }
  if (entry.length === 2) {
    return true;
  }
  return entry.length === 3 && floor.secondOption !== undefined && floor.secondOption(entry[2]);
}

export function matchesRuleFloor(entry: unknown, floor: RuleFloor): boolean {
  if (floor.kind === "error-only") {
    return entry === "error" || (Array.isArray(entry) && entry.length === 1);
  }
  if (floor.kind === "positional") {
    return matchesPositionalFloor(entry, floor);
  }
  return matchesObjectFloor(entry, floor);
}
