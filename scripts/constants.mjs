/** 从 src/contracts/constants.ts 解析数值常量（门禁脚本单一真相源，避免双份定义漂移）。 */
import { read } from "./lib.mjs";

/**
 * 安全求值一个只含数字、四则运算与括号的表达式（不使用 eval/Function）。
 * 支持 + - * / ( ) 与十进制数字；`*` `/` 优先级高于 `+` `-`。
 * 遇到任何其它字符直接抛错，避免"悄悄回退到硬编码值"。
 */
export function evaluateNumericExpression(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if ("+-*/()".includes(ch)) {
      tokens.push({ kind: "op", value: ch });
      i += 1;
      continue;
    }
    const match = /^\d+(?:\.\d+)?/.exec(expr.slice(i));
    if (!match) throw new Error(`unsupported character in expression: ${ch}`);
    tokens.push({ kind: "num", value: Number(match[0]) });
    i += match[0].length;
  }
  let pos = 0;
  const peek = () => tokens[pos];
  const eat = (value) => {
    const token = peek();
    if (!token || token.kind !== "op" || token.value !== value) return false;
    pos += 1;
    return true;
  };
  // 递归下降：expression := term (('+'|'-') term)*
  function parseExpression() {
    let value = parseTerm();
    for (;;) {
      if (eat("+")) value += parseTerm();
      else if (eat("-")) value -= parseTerm();
      else return value;
    }
  }
  // term := unary (('*'|'/') unary)*
  function parseTerm() {
    let value = parseUnary();
    for (;;) {
      if (eat("*")) value *= parseUnary();
      else if (eat("/")) value /= parseUnary();
      else return value;
    }
  }
  // unary := ('+'|'-') unary | primary
  function parseUnary() {
    if (eat("+")) return parseUnary();
    if (eat("-")) return -parseUnary();
    return parsePrimary();
  }
  // primary := number | '(' expression ')'
  function parsePrimary() {
    const token = peek();
    if (!token) throw new Error("unexpected end of expression");
    if (token.kind === "num") {
      pos += 1;
      return token.value;
    }
    if (eat("(")) {
      const value = parseExpression();
      if (!eat(")")) throw new Error("missing closing parenthesis");
      return value;
    }
    throw new Error(`unexpected token: ${String(token.value)}`);
  }
  const result = parseExpression();
  if (pos !== tokens.length) throw new Error("trailing tokens in expression");
  return result;
}

/**
 * 解析 `export const NAME = <数值表达式>;`
 * 支持仅由数字、四则运算与括号组成的表达式（如 `256 * 1024`、`0.9`）。
 */
export function numericConstant(name, file = "src/contracts/constants.ts") {
  const src = read(file);
  const re = new RegExp(`export\\s+const\\s+${name}\\s*=\\s*([^;\\n]+);`);
  const match = re.exec(src);
  if (!match) throw new Error(`${file}: missing export const ${name}`);
  const expr = match[1].trim();
  if (!/^[\d\s.*+()/-]+$/.test(expr)) {
    throw new Error(`${file}: ${name} is not a plain numeric expression: ${expr}`);
  }
  const value = evaluateNumericExpression(expr);
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new Error(`${file}: ${name} did not evaluate to a finite number`);
  }
  return value;
}
