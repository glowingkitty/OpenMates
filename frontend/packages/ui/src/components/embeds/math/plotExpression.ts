// frontend/packages/ui/src/components/embeds/math/plotExpression.ts
// Helpers for adapting model-generated plot expressions to function-plot syntax.
// The model and users commonly write Euler exponentials as e^(x), while the
// function-plot parser expects exp(x) and otherwise treats e as an undefined
// symbol. Keeping this conversion isolated makes renderer behavior testable.
// It also checks that the text is a formula the plot can draw.
// Architecture: docs/architecture/embeds.md

const EULER_NUMBER_LITERAL = "2.718281828459045";

/** Longest accepted formula; real plots stay far below it. */
const MAX_FORMULA_LENGTH = 1000;

/** One number, name, operator or run of spaces. Nothing else belongs in a formula. */
const FORMULA_TOKEN = /\s+|(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?|[a-zA-Z_][a-zA-Z0-9_]*|[<>]=?|[=!]=|[-+*/^%(),!?:]/y;

/** The variable, the constants and the math functions a plot may name. */
const FORMULA_NAMES = new Set([
  "x", "e", "E", "pi", "PI",
  "LN2", "LN10", "LOG2E", "LOG10E", "SQRT1_2", "SQRT2",
  "sin", "cos", "tan", "cot", "sec", "csc",
  "asin", "acos", "atan", "atan2", "arcsin", "arccos", "arctan",
  "sinh", "cosh", "tanh", "asinh", "acosh", "atanh",
  "exp", "expm1", "log", "ln", "log1p", "log2", "log10",
  "sqrt", "cbrt", "nthRoot", "pow", "hypot",
  "abs", "sign", "floor", "ceil", "round", "trunc", "min", "max", "mod",
]);

function isWordChar(char: string | undefined): boolean {
  return !!char && /[a-zA-Z0-9_]/.test(char);
}

function readBalancedParentheses(value: string, openIndex: number): { inner: string; endIndex: number } | null {
  let depth = 0;

  for (let index = openIndex; index < value.length; index += 1) {
    const char = value[index];
    if (char === "(") depth += 1;
    if (char === ")") depth -= 1;

    if (depth === 0) {
      return {
        inner: value.slice(openIndex + 1, index),
        endIndex: index,
      };
    }
  }

  return null;
}

function readExponentToken(value: string, startIndex: number): { token: string; endIndex: number } | null {
  let index = startIndex;
  if (value[index] === "+" || value[index] === "-") index += 1;

  const tokenStart = index;
  while (index < value.length && /[a-zA-Z0-9_.]/.test(value[index])) {
    index += 1;
  }

  if (index === tokenStart) return null;

  return {
    token: value.slice(startIndex, index),
    endIndex: index - 1,
  };
}

/**
 * Throw unless the text is a formula: numbers, known names and operators.
 */
function assertPlainFormula(expression: string): void {
  if (expression.length > MAX_FORMULA_LENGTH) throw new Error("This formula is too long to plot");
  let index = 0;
  while (index < expression.length) {
    FORMULA_TOKEN.lastIndex = index;
    const token = FORMULA_TOKEN.exec(expression)?.[0];
    if (!token) throw new Error("This formula contains characters that cannot be plotted");
    if (/^[a-zA-Z_]/.test(token) && !FORMULA_NAMES.has(token)) {
      throw new Error(`"${token}" cannot be used in a plot`);
    }
    index += token.length;
  }
}

/** Check a formula from a chat and rewrite it to the syntax of the plot library. */
export function normalizePlotExpression(expression: string): string {
  assertPlainFormula(expression);
  let normalized = "";

  for (let index = 0; index < expression.length; index += 1) {
    const char = expression[index];
    const isStandaloneEuler = char === "e" && !isWordChar(expression[index - 1]) && !isWordChar(expression[index + 1]);

    if (!isStandaloneEuler) {
      normalized += char;
      continue;
    }

    let cursor = index + 1;
    while (expression[cursor] === " ") cursor += 1;

    if (expression[cursor] !== "^") {
      normalized += EULER_NUMBER_LITERAL;
      continue;
    }

    cursor += 1;
    while (expression[cursor] === " ") cursor += 1;

    if (expression[cursor] === "(") {
      const balanced = readBalancedParentheses(expression, cursor);
      if (balanced) {
        normalized += `exp(${balanced.inner})`;
        index = balanced.endIndex;
        continue;
      }
    }

    const exponent = readExponentToken(expression, cursor);
    if (exponent) {
      normalized += `exp(${exponent.token})`;
      index = exponent.endIndex;
      continue;
    }

    normalized += EULER_NUMBER_LITERAL;
  }

  return normalized;
}
