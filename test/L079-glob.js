// L079-glob: glob.match with delimiters (gobwas/glob semantics), glob.quote_meta
// (DESIGN.md "Leaves"). A pattern matches a string whole: `*` and `?` never take a
// separator, `**` takes anything, a class or a literal is not limited by the
// separators, `{a,b}` is one of its alternatives, and `\c` is the character c.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (query, extra = {}) => rego({ modules: [], query, ...extra });
const value = (expr, extra) => JSON.parse(run(`x := ${expr}`, extra))[0]?.bindings.x;
const match = (pattern, delimiters, string) =>
  value(`glob.match(${JSON.stringify(pattern)}, ${JSON.stringify(delimiters)}, ${JSON.stringify(string)})`);

test('wildcards and separators: null none, [] the default dot, an array its characters', () => {
  assert.equal(match('*.github.com', ['.'], 'api.github.com'), true);
  assert.equal(match('*.github.com', ['.'], 'api.cdn.github.com'), false);
  assert.equal(match('api.**.com', ['.'], 'api.cdn.github.com'), true);
  assert.equal(match('*', [], 'foo.bar'), false);
  assert.equal(match('*', null, 'foo.bar'), true);
  assert.equal(match('*?*', ['.', '/'], 'a/b'), false);
  assert.equal(match('?at', ['f'], 'fat'), false);
  assert.equal(match('?', null, ''), false);
  assert.equal(match('***', ['.'], 'a.b'), true);
  assert.equal(match('**/x', null, 'x'), false);
  assert.equal(match('a/**/b', null, 'a/b'), false);
  assert.equal(match('a/**/b', null, 'a//b'), true);
  assert.equal(match('?', null, 'é'), true);
  assert.equal(match('*', ['é'], 'aéb'), false);
});

test('classes and alternatives, escapes and literals', () => {
  assert.equal(match('[abc]at', [], 'cat'), true);
  assert.equal(match('[!abc]at', [], 'cat'), false);
  assert.equal(match('[a-c]at', [], 'bat'), true);
  assert.equal(match('[!a-c]at', [], 'fat'), true);
  assert.equal(match('[!a]', ['.'], '.'), true);
  assert.equal(match('[^a]', null, '^'), true);
  assert.equal(match('[-a]', null, '-'), true);
  // NUL is an ordinary character in a class and a range, and a range's ends are the
  // raw characters around its `-`: `[\-a]` is the range `\` to `a`.
  assert.equal(match('[\0-a]', null, '\0'), true);
  assert.equal(match('[\0]', null, '\0'), true);
  assert.equal(match('[\\-a]', null, '^'), true);
  assert.equal(match('[\\-a]', null, '-'), false);
  assert.equal(match('{cat,bat,[fr]at}', [], 'rat'), true);
  assert.equal(match('{a,{b,c}}d', null, 'cd'), true);
  assert.equal(match('{**/,}x', null, 'x'), true);
  assert.equal(match('\\*', null, '*'), true);
  assert.equal(match('\\*', null, 'a'), false);
  assert.equal(match('a}b,c', null, 'a}b,c'), true);
  // A `}` with no `{` open is a literal, and `[-a-c]` is the list `-`, `a`, `c`.
  assert.equal(match('}', null, '}'), true);
  assert.equal(match('{a}}', null, 'a}'), true);
  assert.equal(match('[-a-c]', null, '-'), true);
  assert.equal(match('[-a-c]', null, 'a'), true);
  assert.equal(match('[-a-c]', null, 'b'), false);
  assert.equal(match('[-a-c]', null, 'c'), true);
  assert.equal(match('[--0]', null, '.'), true);
});

test('a long pattern and deeply nested alternatives match without overflowing', () => {
  assert.equal(match('?'.repeat(5000), null, 'a'.repeat(5000)), true);
  assert.equal(match('?'.repeat(5000), null, 'a'.repeat(4999)), false);
  assert.equal(match('*'.repeat(2000), null, 'a'.repeat(2000)), true);
  assert.equal(match('{'.repeat(1000) + 'a' + '}'.repeat(1000), null, 'a'), true);
  assert.equal(match('{a,'.repeat(1000) + 'b' + '}'.repeat(1000), null, 'b'), true);
  assert.equal(match('{a,'.repeat(1000) + 'b' + '}'.repeat(1000), null, 'a'), true);
});

test('glob.quote_meta escapes the metacharacters and nothing else', () => {
  assert.equal(value('glob.quote_meta("*.github.com")'), '\\*.github.com');
  assert.equal(value('glob.quote_meta("*?[]{}\\\\")'), '\\*\\?\\[\\]\\{\\}\\\\');
  assert.equal(match('\\*\\?', null, '*?'), true);
});

test('a malformed pattern and a wrong operand are builtin errors, set aside unless strict', () => {
  // gobwas v1's own words, byte offset and all, behind OPA's `glob.match: ` prefix.
  const malformed = [
    ['[z-a]', 'glob.match: glob: syntax error at 5: range hi character is less than lo'],
    ['[a-\0]', 'glob.match: glob: syntax error at 5: range hi character is less than lo'],
    ['[]', 'glob.match: glob: syntax error at 2: could not parse range'],
    ['[!]', 'glob.match: glob: syntax error at 3: could not parse range'],
    ['[a-cx]', 'glob.match: glob: syntax error at 5: expected close range character'],
    ['[a-c-]', 'glob.match: glob: syntax error at 5: expected close range character'],
    ['[\\--0]', 'glob.match: glob: syntax error at 5: expected close range character'],
    ['[ab', 'glob.match: glob: syntax error at 3: unexpected end of input'],
    ['[', 'glob.match: glob: syntax error at 1: unexpected end of input'],
    ['[a-]', 'glob.match: glob: syntax error at 4: unexpected end of input'],
    ['{a,b', 'glob.match: glob: syntax error at 4: unclosed `{`'],
    ['a\\', 'glob.match: glob: syntax error at 2: trailing backslash'],
    // The offset counts bytes: `é` is two of them.
    ['é[z-a]', 'glob.match: glob: syntax error at 7: range hi character is less than lo'],
    ['{é', 'glob.match: glob: syntax error at 3: unclosed `{`'],
  ];
  for (const [pattern, message] of malformed) {
    assert.equal(match(pattern, null, 'a'), undefined, pattern);
    assert.throws(
      () => run(`x := glob.match(${JSON.stringify(pattern)}, null, "a")`, { strict: true }),
      (err) => err.code === 'eval_builtin_error' && err.message === message,
      pattern,
    );
  }
  const wrong = [
    ['glob.match(input, null, "a")', 1, 'glob.match: operand 1 must be string but got number'],
    ['glob.match("a", input, "a")', 'x', 'glob.match: operand 2 must be one of {null, array} but got string'],
    ['glob.match("a", input, "a")', [1], 'glob.match: operand 2 must be array of runes but got array containing number'],
    ['glob.match("a", null, input)', 1, 'glob.match: operand 3 must be string but got number'],
    ['glob.quote_meta(input)', 1, 'glob.quote_meta: operand 1 must be string but got number'],
  ];
  for (const [expr, input, message] of wrong) {
    assert.throws(
      () => run(`x := ${expr}`, { input: JSON.stringify(input), strict: true }),
      (err) => err.code === 'eval_type_error' && err.message === message,
      expr,
    );
    assert.equal(run(`x := ${expr}`, { input: JSON.stringify(input) }), '[]', expr);
  }
  for (const delimiters of [['ab'], ['']]) {
    assert.throws(
      () => run('x := glob.match("a", input, "a")', { input: JSON.stringify(delimiters), strict: true }),
      (err) => err.code === 'eval_type_error'
        && err.message === 'glob.match: operand 2 must be array of runes but got array containing string',
    );
    assert.equal(
      run('x := glob.match("a", input, "a")', { input: JSON.stringify(delimiters) }), '[]',
    );
  }
});
