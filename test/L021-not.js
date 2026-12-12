// L021-not: Negation: `not expr`, undefined as true (DESIGN.md "Evaluation"). A negated
// literal holds when the literal it negates has no environment, binds nothing itself, and
// reads only variables the body around it binds, before or after it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const bound = (text, value) =>
  `[{"bindings":{"x":${value}},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;
const p = (body) => [`package test\np if { ${body} }`];

test('undefined and false hold, a defined true value does not', () => {
  assert.equal(run(p('not false'), 'x := data.test.p'), bound('x := data.test.p', 'true'));
  assert.equal(run(p('not true'), 'x := data.test.p'), '[]');
  assert.equal(run(p('not input.x'), 'x := data.test.p'), bound('x := data.test.p', 'true'));
  assert.equal(
    run(p('not input.x'), 'x := data.test.p', { input: '{"x":false}' }),
    bound('x := data.test.p', 'true'),
  );
  assert.equal(run(p('not 1 = 2'), 'x := data.test.p'), bound('x := data.test.p', 'true'));
  assert.equal(run(p('not 1 = 1'), 'x := data.test.p'), '[]');
  assert.equal(run(p('not (1 = 2)'), 'x := data.test.p'), bound('x := data.test.p', 'true'));
});

test('variables are bound around the negation, never by it', () => {
  assert.equal(run(p('x := 1; not x = 2'), 'x := data.test.p'), bound('x := data.test.p', 'true'));
  const later = ['package test\np := a if { not a = 1; a = 2 }'];
  assert.equal(run(later, 'x := data.test.p'), bound('x := data.test.p', '2'));
  const laterFails = ['package test\np := a if { not a = 2; a = 2 }'];
  assert.equal(run(laterFails, 'x := data.test.p'), '[]');
  assert.throws(
    () => run(['package test\np := x if { not input.a[x] }'], 'x := data.test.p', { input: '{"a":[1]}' }),
    (err) => err.code === 'rego_unsafe_var_error',
  );
  assert.equal(
    run(p('not input.a[_]'), 'x := data.test.p', { input: '{"a":[]}' }),
    bound('x := data.test.p', 'true'),
  );
  assert.equal(run(p('not input.a[_]'), 'x := data.test.p', { input: '{"a":[1]}' }), '[]');
});

test('a negated body, and a keyword ref head', () => {
  const body = ['package test\np if { not { input.a; input.b } }'];
  assert.equal(run(body, 'x := data.test.p', { input: '{"a":true}' }), bound('x := data.test.p', 'true'));
  assert.equal(run(body, 'x := data.test.p', { input: '{"a":true,"b":true}' }), '[]');
  const keyword = ['package test\np if { not.foo == 3 }\nnot.foo := 3'];
  assert.equal(run(keyword, 'x := data.test.p'), bound('x := data.test.p', 'true'));
});

test('errors: a nested conflict propagates, a builtin error is undefined unless strict', () => {
  const nested = ['package test\np if { not data.test.q }\nq := 1\nq := 2'];
  assert.throws(
    () => run(nested, 'x := data.test.p'),
    (err) => err.code === 'eval_conflict_error',
  );
  assert.equal(run(p('not 1 / 0 = 1'), 'x := data.test.p'), bound('x := data.test.p', 'true'));
  assert.throws(
    () => run(p('not 1 / 0 = 1'), 'x := data.test.p', { strict: true }),
    (err) => err.code === 'eval_builtin_error',
  );
});

test('a builtin error ends one argument combination, not the literal', () => {
  const input = { input: '{"a":[0,2]}' };
  assert.equal(run(p('not 10 / input.a[_] = 5'), 'x := data.test.p', input), '[]');
  assert.equal(
    run(p('not 10 / input.a[_] = 7'), 'x := data.test.p', input),
    bound('x := data.test.p', 'true'),
  );
  assert.equal(run(p('not div(10, input.a[_], 5)'), 'x := data.test.p', input), '[]');
  assert.throws(
    () => run(p('not 10 / input.a[_] = 5'), 'x := data.test.p', { ...input, strict: true }),
    (err) => err.code === 'eval_builtin_error',
  );
});

test('a query keeps its written expression order when a negation is reordered', () => {
  const mod = ['package test\np := 2\nq := 7'];
  assert.equal(
    run(mod, 'not a = 1; a = data.test.p'),
    '[{"bindings":{"a":2},"expressions":[{"text":"not a = 1","value":true},'
      + '{"text":"a = data.test.p","value":true}]}]',
  );
  assert.equal(run(['package test\np := 1'], 'not a = 1; a = data.test.p'), '[]');
  assert.equal(
    run(mod, 'not a = 1; a = data.test.p; data.test.q'),
    '[{"bindings":{"a":2},"expressions":[{"text":"not a = 1","value":true},'
      + '{"text":"a = data.test.p","value":true},{"text":"data.test.q","value":7}]}]',
  );
});

test('a negated body binds its own variables existentially', () => {
  assert.equal(run(p('not { x = 1 }'), 'x := data.test.p'), '[]');
  assert.equal(run(p('not { x := 1; x == 2 }'), 'x := data.test.p'), bound('x := data.test.p', 'true'));
  assert.equal(run(p('not { x := 1; x == 1 }'), 'x := data.test.p'), '[]');
});

test('a builtin nested in a later argument cannot rebind an earlier one', () => {
  const input = { input: '{"a":[2],"b":[4]}' };
  const sum = 'x := (10 / input.a[_]) + (100 / input.b[_])';
  assert.equal(run([], sum, input), bound(sum, '30'));
  assert.equal(run(p('not (10 / input.a[_]) + (100 / input.b[_]) = 30'), 'x := data.test.p', input), '[]');
  assert.equal(
    run(p('not (10 / input.a[_]) + (100 / input.b[_]) = 31'), 'x := data.test.p', input),
    bound('x := data.test.p', 'true'),
  );
  assert.equal(
    run(p('not 10 / (input.a[_] - 2) = 5'), 'x := data.test.p', { input: '{"a":[4]}' }),
    '[]',
  );
  assert.equal(
    run(p('not 10 / (input.a[_] - 2) = 2'), 'x := data.test.p', { input: '{"a":[4]}' }),
    bound('x := data.test.p', 'true'),
  );
  const deep = 'not plus(1, plus(10 / input.a[_], plus(100 / input.b[_], 1000 / input.c[_])))';
  const deepInput = { input: '{"a":[2],"b":[4],"c":[8]}' };
  assert.equal(run(p(`${deep} = 156`), 'x := data.test.p', deepInput), '[]');
  assert.equal(
    run(p(`${deep} = 157`), 'x := data.test.p', deepInput),
    bound('x := data.test.p', 'true'),
  );
  // An error in the inner call, and in the outer one, ends only its combination:
  // the combination that still gives the literal an environment decides.
  const errors = { input: '{"a":[0,2],"b":[0,4]}' };
  assert.equal(run(p('not (10 / input.a[_]) + (100 / input.b[_]) = 30'), 'x := data.test.p', errors), '[]');
  assert.equal(
    run(p('not (10 / input.a[_]) + (100 / input.b[_]) = 31'), 'x := data.test.p', errors),
    bound('x := data.test.p', 'true'),
  );
  const outer = { input: '{"a":[2],"b":[2,4]}' };
  assert.equal(run(p('not 10 / ((input.a[_] - 2) + (input.b[_] - 2)) = 5'), 'x := data.test.p', outer), '[]');
  assert.equal(
    run(p('not 10 / ((input.a[_] - 2) + (input.b[_] - 2)) = 6'), 'x := data.test.p', outer),
    bound('x := data.test.p', 'true'),
  );
  assert.throws(
    () => run(
      p('not (10 / input.a[_]) + (100 / input.b[_]) = 30'),
      'x := data.test.p',
      { input: '{"a":[0,2],"b":[4]}', strict: true },
    ),
    (err) => err.code === 'eval_builtin_error',
  );
});
