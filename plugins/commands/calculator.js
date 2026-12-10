'use strict';
/**
 * ARIES MD — .calc / .calculator
 * Safe expression evaluator: tokenise + shunting-yard + RPN evaluation.
 * NO eval() and NO Function() — arbitrary code can never run through this.
 * Supports + - * / % ^, parentheses, unary minus and decimals.
 */

function tokenise(expr) {
  const tokens = [];
  let i = 0;
  while (i < expr.length) {
    const ch = expr[i];
    if (ch === ' ' || ch === '\t') { i++; continue; }
    if ((ch >= '0' && ch <= '9') || ch === '.') {
      let num = '';
      let dots = 0;
      while (i < expr.length && ((expr[i] >= '0' && expr[i] <= '9') || expr[i] === '.')) {
        if (expr[i] === '.') dots++;
        num += expr[i];
        i++;
      }
      if (dots > 1 || num === '.' || num === '') throw new Error('Bad number: ' + num);
      tokens.push({ type: 'num', value: parseFloat(num) });
      continue;
    }
    if ('+-*/%^()'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      i++;
      continue;
    }
    throw new Error('Unexpected character: ' + ch);
  }
  return tokens;
}

const PRECEDENCE = { '+': 1, '-': 1, '*': 2, '/': 2, '%': 2, '^': 3, u: 4 };
const RIGHT_ASSOC = { '^': true, u: true };

function toRPN(tokens) {
  const out = [];
  const stack = [];
  let prev = null;
  for (const tok of tokens) {
    if (tok.type === 'num') {
      out.push(tok);
    } else if (tok.value === '(') {
      stack.push(tok);
    } else if (tok.value === ')') {
      let found = false;
      while (stack.length) {
        const top = stack.pop();
        if (top.value === '(') { found = true; break; }
        out.push(top);
      }
      if (!found) throw new Error('Mismatched parentheses');
    } else {
      // Detect unary minus: at the start, or after another operator / '('.
      let op = tok.value;
      if (op === '-' && (!prev || (prev.type === 'op' && prev.value !== ')'))) op = 'u';
      if (op === '+' && (!prev || (prev.type === 'op' && prev.value !== ')'))) {
        prev = tok; // unary plus: ignore it
        continue;
      }
      while (stack.length) {
        const top = stack[stack.length - 1];
        if (top.value === '(') break;
        const pTop = PRECEDENCE[top.value];
        const pOp = PRECEDENCE[op];
        if (pTop > pOp || (pTop === pOp && !RIGHT_ASSOC[op])) out.push(stack.pop());
        else break;
      }
      stack.push({ type: 'op', value: op });
    }
    prev = tok;
  }
  while (stack.length) {
    const top = stack.pop();
    if (top.value === '(' || top.value === ')') throw new Error('Mismatched parentheses');
    out.push(top);
  }
  return out;
}

function evalRPN(rpn) {
  const stack = [];
  for (const tok of rpn) {
    if (tok.type === 'num') { stack.push(tok.value); continue; }
    if (tok.value === 'u') {
      if (stack.length < 1) throw new Error('Invalid expression');
      stack.push(-stack.pop());
      continue;
    }
    if (stack.length < 2) throw new Error('Invalid expression');
    const b = stack.pop();
    const a = stack.pop();
    let r;
    switch (tok.value) {
      case '+': r = a + b; break;
      case '-': r = a - b; break;
      case '*': r = a * b; break;
      case '/':
        if (b === 0) throw new Error('Division by zero');
        r = a / b;
        break;
      case '%':
        if (b === 0) throw new Error('Division by zero');
        r = a % b;
        break;
      case '^': r = Math.pow(a, b); break;
      default: throw new Error('Unknown operator');
    }
    if (!Number.isFinite(r)) throw new Error('Result is not a finite number');
    stack.push(r);
  }
  if (stack.length !== 1) throw new Error('Invalid expression');
  return stack[0];
}

function calculate(expr) {
  const tokens = tokenise(expr);
  if (!tokens.length) throw new Error('Empty expression');
  return evalRPN(toRPN(tokens));
}

module.exports = {
  name: 'calculator',
  category: 'general',
  commands: ['calc', 'calculator'],
  aliases: {},
  description: 'Safe calculator. Usage: .calc <expression>',
  execute: async (ctx) => {
    try {
      const expr = (ctx.text || '').trim();
      if (!expr) {
        await ctx.reply('❌ Usage: .calc <expression>\nExample: .calc (12 + 8) * 3 / 2');
        return;
      }
      if (expr.length > 200) {
        await ctx.reply('❌ That expression is too long (max 200 characters).');
        return;
      }
      let result;
      try {
        result = calculate(expr);
      } catch (err) {
        await ctx.reply('❌ I could not calculate that: ' + err.message + '\nUse numbers with + - * / % ^ and parentheses.');
        return;
      }
      const shown = Number.isInteger(result) ? String(result) : String(Math.round(result * 1e10) / 1e10);
      await ctx.reply('🧮 *' + expr + '* = `' + shown + '`');
    } catch (err) {
      try { await ctx.reply('❌ Calculation failed. Please try again.'); } catch (_) {}
    }
  },
};
