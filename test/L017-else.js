// L017-else: `else` chains on complete rules and functions (DESIGN.md "Rules and documents").
// The first branch that gives a value wins; a defined `false` stops the chain; a body that
// never holds, an undefined head and a non-strict builtin error fall through to the next
// `else`; a nested conflict and a strict builtin error propagate; a `default` answers only
// when every branch is undefined.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const bound = (text, value) =>
  `[{"bindings":{"x":${value}},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;

test('a complete rule takes the first branch that gives a value', () => {
  const chain = ['package test\np := 1 if { input.x == 1 } else := 2 if { input.x == 2 } else := 3'];
  assert.equal(run(chain, 'x := data.test.p', { input: '{"x":1}' }), bound('x := data.test.p', '1'));
  assert.equal(run(chain, 'x := data.test.p', { input: '{"x":2}' }), bound('x := data.test.p', '2'));
  assert.equal(run(chain, 'x := data.test.p', { input: '{"x":3}' }), bound('x := data.test.p', '3'));
  const noValue = ['package test\np if { false } else if { true } else := 3'];
  assert.equal(run(noValue, 'x := data.test.p'), bound('x := data.test.p', 'true'));
  const falseStops = ['package test\np if { false } else := false else := 3'];
  assert.equal(run(falseStops, 'x := data.test.p'), bound('x := data.test.p', 'false'));
  const allUndefined = ['package test\np := 1 if { false } else := 2 if { false }'];
  assert.equal(run(allUndefined, 'x := data.test.p'), '[]');
});

test('an undefined head falls through, as a body that never holds does', () => {
  const head = ['package test\np := input.x if { true } else := 2 if { false } else := 3'];
  assert.equal(run(head, 'x := data.test.p'), bound('x := data.test.p', '3'));
  assert.equal(run(head, 'x := data.test.p', { input: '{"x":7}' }), bound('x := data.test.p', '7'));
  const extent = ['package test\np := 1 if { false } else := 2 if { false } else := 3\nq := 4'];
  assert.equal(run(extent, 'x := data.test'), bound('x := data.test', '{"p":3,"q":4}'));
});

test('an else body declares and unifies its own locals', () => {
  const assigned = ['package test\np := 1 if { false } else := y if { y := 7 }'];
  assert.equal(run(assigned, 'x := data.test.p'), bound('x := data.test.p', '7'));
  const unified = ['package test\np := 1 if { false } else := y if { [y, z] = [7, 8] }'];
  assert.equal(run(unified, 'x := data.test.p'), bound('x := data.test.p', '7'));
  const iterated = ['package test\np := 1 if { false } else := input.a[_]'];
  assert.equal(run(iterated, 'x := data.test.p', { input: '{"a":[2,2]}' }), bound('x := data.test.p', '2'));
  assert.throws(
    () => run(iterated, 'x := data.test.p', { input: '{"a":[1,2]}' }),
    (err) => err.code === 'eval_conflict_error'
      && err.message.startsWith('rule data.test.p produced conflicting values'),
  );
});

test('definitions with chains must agree, the conflict naming the first values', () => {
  const agree = ['package test\np := 1 if { false } else := 2 if { false } else := 3\np := 3'];
  assert.equal(run(agree, 'x := data.test.p'), bound('x := data.test.p', '3'));
  const clash = ['package test\np := 1 if { false } else := 2 if { false } else := 3\np := 2'];
  assert.throws(
    () => run(clash, 'x := data.test.p'),
    (err) => err.code === 'eval_conflict_error'
      && err.message === 'rule data.test.p produced conflicting values:\n'
        + '  3 at module-0.rego:2\n  2 at module-0.rego:3',
  );
});

test('a function chain reads its arguments, patterns and output argument', () => {
  const fn = ['package test\nf(x) := "large" if { x > 100 } else := "small" if { x > 0 } else := "medium"'];
  assert.equal(run(fn, 'x := data.test.f(101)'), bound('x := data.test.f(101)', '"large"'));
  assert.equal(run(fn, 'x := data.test.f(50)'), bound('x := data.test.f(50)', '"small"'));
  assert.equal(run(fn, 'x := data.test.f(-1)'), bound('x := data.test.f(-1)', '"medium"'));
  const pattern = ['package test\nf([a, b]) := a if { a > 10 } else := b'];
  assert.equal(run(pattern, 'x := data.test.f([1, 7])'), bound('x := data.test.f([1, 7])', '7'));
  const output = ['package test\nf(x) := 1 if { x == 1 } else := 2'];
  assert.equal(
    run(output, 'data.test.f(3, y)'),
    '[{"bindings":{"y":2},"expressions":[{"text":"data.test.f(3, y)","value":true}]}]',
  );
  assert.equal(run(output, 'data.test.f(1, 2)'), '[]');
  const head = ['package test\nf(a) := input.x if { true } else := a'];
  assert.equal(run(head, 'x := data.test.f(7)'), bound('x := data.test.f(7)', '7'));
});

test('a default answers only when every branch is undefined', () => {
  const rule = ['package test\ndefault p := 9\np := 1 if { false } else := 2 if { false } else := 3'];
  assert.equal(run(rule, 'x := data.test.p'), bound('x := data.test.p', '3'));
  const ruleUndefined = ['package test\ndefault p := 9\np := 1 if { false } else := 2 if { false }'];
  assert.equal(run(ruleUndefined, 'x := data.test.p'), bound('x := data.test.p', '9'));
  const fn = ['package test\ndefault f(x) := 9\nf(x) := 1 if { x == 1 } else := 2 if { x == 2 }'];
  assert.equal(run(fn, 'x := data.test.f(2)'), bound('x := data.test.f(2)', '2'));
  assert.equal(run(fn, 'x := data.test.f(3)'), bound('x := data.test.f(3)', '9'));
});

test('errors: a nested conflict propagates, a builtin error falls through unless strict', () => {
  const nested = ['package test\np := data.test.q if { true } else := 2\nq := 1\nq := 2'];
  assert.throws(
    () => run(nested, 'x := data.test.p'),
    (err) => err.code === 'eval_conflict_error'
      && err.message.startsWith('rule data.test.q produced conflicting values'),
  );
  const builtin = ['package test\np := 1 if { false } else := 2 if { y := 1 / 0 } else := 3'];
  assert.equal(run(builtin, 'x := data.test.p'), bound('x := data.test.p', '3'));
  assert.throws(
    () => run(builtin, 'x := data.test.p', { strict: true }),
    (err) => err.code === 'eval_builtin_error',
  );
  const fnBuiltin = ['package test\nf(x) := 1 / 0 if { true } else := 2'];
  assert.equal(run(fnBuiltin, 'x := data.test.f(1)'), bound('x := data.test.f(1)', '2'));
  assert.throws(
    () => run(fnBuiltin, 'x := data.test.f(1)', { strict: true }),
    (err) => err.code === 'eval_builtin_error',
  );
});

test('a builtin error ends one argument combination, not the branch', () => {
  const input = { input: '{"a":[0,2]}' };
  const head = ['package test\np := 10 / input.a[_] if { true } else := 9'];
  assert.equal(run(head, 'x := data.test.p', input), bound('x := data.test.p', '5'));
  assert.throws(
    () => run(head, 'x := data.test.p', { ...input, strict: true }),
    (err) => err.code === 'eval_builtin_error',
  );
  const body = ['package test\np := 1 if { y := 10 / input.a[_]; y == 5 } else := 9'];
  assert.equal(run(body, 'x := data.test.p', input), bound('x := data.test.p', '1'));
  const fn = ['package test\nf(v) := 10 / v[_] if { true } else := 9'];
  assert.equal(run(fn, 'x := data.test.f([0,2])'), bound('x := data.test.f([0,2])', '5'));
  const fnBody = ['package test\nf(v) := 1 if { y := 10 / v[_]; y == 5 } else := 9'];
  assert.equal(run(fnBody, 'x := data.test.f([0,2])'), bound('x := data.test.f([0,2])', '1'));
  const literal = ['package test\np := 1 if { div(10, input.a[_], 5) } else := 9'];
  assert.equal(run(literal, 'x := data.test.p', input), bound('x := data.test.p', '1'));
  const allError = ['package test\np := 10 / input.a[_] if { true } else := 9'];
  assert.equal(
    run(allError, 'x := data.test.p', { input: '{"a":[0,0]}' }),
    bound('x := data.test.p', '9'),
  );
});

test('a builtin nested in a later argument cannot rebind an earlier one', () => {
  const sum = 'x := (10 / input.a[_]) + (100 / input.b[_])';
  assert.equal(run([], sum, { input: '{"a":[2],"b":[4]}' }), bound(sum, '30'));
  const rows = [12, 15, 27, 30]
    .map((v) => `{"bindings":{"x":${v}},"expressions":[{"text":${JSON.stringify(sum)},"value":true}]}`)
    .join(',');
  assert.equal(run([], sum, { input: '{"a":[2,5],"b":[4,10]}' }), `[${rows}]`);
  const inner = 'x := 10 / (input.a[_] - 2)';
  assert.equal(run([], inner, { input: '{"a":[4]}' }), bound(inner, '5'));
  const output = 'div(10, input.a[_] - 2, x)';
  assert.equal(run([], output, { input: '{"a":[4]}' }), bound(output, '5'));
  const deep = 'x := plus(1, plus(10 / input.a[_], plus(100 / input.b[_], 1000 / input.c[_])))';
  assert.equal(run([], deep, { input: '{"a":[2],"b":[4],"c":[8]}' }), bound(deep, '156'));
  // An error in the inner call, and in the outer one, ends only its combination.
  assert.equal(run([], sum, { input: '{"a":[2],"b":[0,4]}' }), bound(sum, '30'));
  const outer = 'x := 10 / ((input.a[_] - 2) + (input.b[_] - 2))';
  assert.equal(run([], outer, { input: '{"a":[2],"b":[2,4]}' }), bound(outer, '5'));
  assert.throws(
    () => run([], sum, { input: '{"a":[0,2],"b":[4]}', strict: true }),
    (err) => err.code === 'eval_builtin_error',
  );
  const errors = { input: '{"a":[0,2],"b":[0,4]}' };
  const head = ['package test\np := (10 / input.a[_]) + (100 / input.b[_]) if { true } else := 9'];
  assert.equal(run(head, 'x := data.test.p', errors), bound('x := data.test.p', '30'));
  const body = ['package test\np := 1 if { y := (10 / input.a[_]) + (100 / input.b[_]); y == 30 } else := 9'];
  assert.equal(run(body, 'x := data.test.p', errors), bound('x := data.test.p', '1'));
  const bodyMiss = ['package test\np := 1 if { y := (10 / input.a[_]) + (100 / input.b[_]); y == 31 } else := 9'];
  assert.equal(run(bodyMiss, 'x := data.test.p', errors), bound('x := data.test.p', '9'));
});
