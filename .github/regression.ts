// Compare both trees without executing code from the base commit. Reviewers still
// need to check that each changed assertion exercises the defect in question.
import { $ } from 'bun';
import assert from 'node:assert/strict';
import ts from 'typescript';

const coverageFile = /^(test\/[^/]+\.test\.m?js|qa\/(checks\.ts|endurance\.ts|replays\.json))$/;
const binary = new Set(['equal','notEqual','strictEqual','notStrictEqual','deepEqual','notDeepEqual',
  'deepStrictEqual','notDeepStrictEqual','match','doesNotMatch','rejects','throws','doesNotReject','doesNotThrow']);

// Ignore trivia, quote style, redundant parentheses and assertion messages.
function structure(node: ts.Node): unknown {
  if (ts.isParenthesizedExpression(node)) return structure(node.expression);
  if (ts.isLiteralExpression(node) || ts.isIdentifier(node)) return [node.kind, node.text];
  const children: unknown[] = [];
  ts.forEachChild(node, child => { children.push(structure(child)); });
  return [node.kind, ...children];
}

function dynamic(node: ts.Node): boolean {
  if (ts.isIdentifier(node)) return true;
  return !!ts.forEachChild(node, dynamic);
}

function skipped(option: ts.Expression) {
  return ts.isObjectLiteralExpression(option) && option.properties.some(p =>
    p.name && ['skip', 'todo'].includes(p.name.getText().replace(/['"]/g,'')) &&
    !(ts.isPropertyAssignment(p) && p.initializer.kind === ts.SyntaxKind.FalseKeyword));
}

export function evidence(path: string, source: string): string[] {
  if (!coverageFile.test(path)) return [];
  if (path === 'qa/replays.json') {
    const scenarios = JSON.parse(source);
    return scenarios.map(({ steps, expected }: {steps: unknown[]; expected: unknown[]}) => {
      assert(Array.isArray(steps) && steps.length && Array.isArray(expected), 'Invalid replay case');
      return JSON.stringify([steps, expected]);
    });
  }
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true);
  const result: string[] = [];
  function visit(node: ts.Node, active: boolean) {
    if (ts.isCallExpression(node)) {
      const fn = node.expression;
      const args = node.arguments;
      if (ts.isIdentifier(fn) && fn.text === 'test') {
        const body = args.at(-1);
        if (body && !args.some(skipped) && (ts.isArrowFunction(body) || ts.isFunctionExpression(body))) {
          visit(body.body, true);
        }
        return;
      }
      if (ts.isPropertyAccessExpression(fn) && fn.expression.getText() === 'test') return;
      if (active) {
        let op = '';
        let operands: readonly ts.Expression[] = [];
        if (path === 'qa/checks.ts' && ts.isIdentifier(fn) && fn.text === 'check') {
          op = 'check';
          operands = args.slice(1, 2);
        } else if (ts.isIdentifier(fn) && fn.text === 'assert') {
          op = 'ok';
          operands = args.slice(0, 1);
        } else if (ts.isPropertyAccessExpression(fn) && fn.expression.getText() === 'assert') {
          op = fn.name.text;
          if (op === 'ok') operands = args.slice(0, 1);
          else if (binary.has(op)) operands = args.slice(0, 2);
        }
        if (operands.some(dynamic)) result.push(JSON.stringify([op, ...operands.map(structure)]));
      }
    }
    ts.forEachChild(node, child => visit(child, active));
  }
  visit(file, path.startsWith('qa/'));
  return result;
}

async function inventory(ref: string) {
  const paths = (await $`git ls-tree -r --name-only -z ${ref} -- test qa`.text()).split('\0').filter(p => coverageFile.test(p));
  const entries = await Promise.all(paths.map(async path => evidence(path, await $`git show ${ref + ':' + path}`.text())));
  return new Set(entries.flat());
}

export async function requireCoverage(base: string) {
  assert.match(base, /^[a-f0-9]{40}$/);
  const paths = (await $`git diff --no-renames --name-only -z ${base} HEAD`.text()).split('\0');
  if (!paths.some(path => /^(src\/|public\/|lib\/|server\.js$|start-)/.test(path))) return;
  const previous = await inventory(base);
  const current = await inventory('HEAD');
  assert([...current].some(item => !previous.has(item)),
    'Runtime changes require a new or changed assertion, browser check or replay scenario. Include the failing case.');
}

const base = process.env.REGRESSION_BASE;
if (import.meta.main && base && !/^0+$/.test(base)) await requireCoverage(base);
