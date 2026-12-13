// L018-ref-heads: general ref heads (DESIGN.md "Rules and documents"). A ref rule set
// defines the object under its ground prefix, one nested path per definition and body
// environment, a whole value or a set element at its end; the documents under it merge
// into the same object, and two definitions that disagree at one path conflict. A keyword
// right before `.` heads a ref.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { rego } from '../src/index.js';

const run = (modules, query, extra = {}) => rego({ modules, query, ...extra });
const bound = (text, value) =>
  `[{"bindings":{"x":${value}},"expressions":[{"text":${JSON.stringify(text)},"value":true}]}]`;
const conflict = (err) => err.code === 'eval_conflict_error' && err.message === 'object keys must be unique';

test('a general ref head defines a nested object, variables anywhere in it', () => {
  const general = ['package test\np.q[x].r := v if { x := "a"; v := 1 }'];
  assert.equal(run(general, 'x := data.test.p'), bound('x := data.test.p', '{"q":{"a":{"r":1}}}'));
  const indexed = ['package test\np[q].r := i if q := ["a", "b", "c"][i]'];
  assert.equal(
    run(indexed, 'x := data.test.p'),
    bound('x := data.test.p', '{"a":{"r":0},"b":{"r":1},"c":{"r":2}}'),
  );
  const fromInput = ['package test\np[input.x].r := "foo"'];
  assert.equal(
    run(fromInput, 'x := data.test.p', { input: '{"x":"a"}' }),
    bound('x := data.test.p', '{"a":{"r":"foo"}}'),
  );
  const headBinds = ['package test\np[input.xs[i]].r := i'];
  assert.equal(
    run(headBinds, 'x := data.test.p', { input: '{"xs":["a","b"]}' }),
    bound('x := data.test.p', '{"a":{"r":0},"b":{"r":1}}'),
  );
  const valueBinds = ['package test\np[q].r := input.o[q]'];
  assert.equal(
    run(valueBinds, 'x := data.test.p', { input: '{"o":{"a":1}}' }),
    bound('x := data.test.p', '{"a":{"r":1}}'),
  );
  const noValue = ['package test\np.q[r].s if r := "a"'];
  assert.equal(run(noValue, 'x := data.test.p'), bound('x := data.test.p', '{"q":{"a":{"s":true}}}'));
  const empty = ['package test\np[x].r := 1 if { x := "a"; false }'];
  assert.equal(run(empty, 'x := data.test.p'), bound('x := data.test.p', '{}'));
});

test('a contains ref head is a set at a dynamic path, merged with the set under it', () => {
  const leaf = ['package test\np[q].r contains s if { q := "a"; s := 1 }\np.b.r contains 2'];
  assert.equal(run(leaf, 'x := data.test.p'), bound('x := data.test.p', '{"a":{"r":[1]},"b":{"r":[2]}}'));
  const union = ['package test\np[q] contains 1 if q := "b"\np.b contains 2'];
  assert.equal(run(union, 'x := data.test.p'), bound('x := data.test.p', '{"b":[1,2]}'));
  const elementBinds = ['package test\np[q].r contains input.o[q]'];
  assert.equal(
    run(elementBinds, 'x := data.test.p', { input: '{"o":{"a":1}}' }),
    bound('x := data.test.p', '{"a":{"r":[1]}}'),
  );
  assert.equal(run(union, 'x := data.test.p.b'), bound('x := data.test.p.b', '[1,2]'));
});

test('partial-object rules and the documents under a ref head merge into it', () => {
  const mixed = ['package test\np[x].r := 1 if x := "a"\np[y] := 2 if y := "b"'];
  assert.equal(run(mixed, 'x := data.test.p'), bound('x := data.test.p', '{"a":{"r":1},"b":2}'));
  const children = [
    'package test\np[x].r := 1 if x := "a"\np.b := 2\np.c[y] := 3 if y := "d"\np.e[z].s := 4 if z := "f"\np.g.h := 5',
  ];
  assert.equal(
    run(children, 'x := data.test.p'),
    bound('x := data.test.p', '{"a":{"r":1},"b":2,"c":{"d":3},"e":{"f":{"s":4}},"g":{"h":5}}'),
  );
  const extent = ['package test\np[x].r := 1 if x := "a"\np.b.c := 2'];
  assert.equal(run(extent, 'x := data.test'), bound('x := data.test', '{"p":{"a":{"r":1},"b":{"c":2}}}'));
  const agree = ['package test\np[x] := {"r": 0} if x := "a"\np.a.r := 0'];
  assert.equal(run(agree, 'x := data.test.p'), bound('x := data.test.p', '{"a":{"r":0}}'));
});

test('definitions that disagree at one path conflict', () => {
  const self = ['package test\np[x].r := 1 if x := "a"\np[x].r := 2 if x := "a"'];
  assert.throws(() => run(self, 'x := data.test.p'), conflict);
  const overlap = ['package test\np[x].r := 1 if x := "a"\np.a.r := 2'];
  assert.throws(() => run(overlap, 'x := data.test.p'), conflict);
  const injected = ['package test\np[x] := {"r": 0} if x := "a"\np.a.s := 1'];
  assert.throws(() => run(injected, 'x := data.test.p'), conflict);
  const setAgainstObject = ['package test\np[x] := {"a"} if x := "b"\np.b contains "c"'];
  assert.throws(() => run(setAgainstObject, 'x := data.test.p'), conflict);
  const objectKeys = ['package test\np.q.r := 1\np.q[s] := 2 if s := "r"'];
  assert.throws(() => run(objectKeys, 'x := data.test.p'), conflict);
});

test('a deep query reads through a ref head, a variable segment iterating it', () => {
  const deep = ['package test\np.q[r].s := 1 if r := "foo"\np.q[r].s := 2 if r := "bar"'];
  assert.equal(run(deep, 'x := data.test.p.q.foo.s'), bound('x := data.test.p.q.foo.s', '1'));
  const rows = JSON.parse(run(deep, 'data.test.p.q[i].s = x')).map((row) => row.bindings);
  assert.deepEqual(rows.sort((a, b) => (a.i < b.i ? -1 : 1)), [{ i: 'bar', x: 2 }, { i: 'foo', x: 1 }]);
  const missing = ['package test\np[x].r := 1 if x := "a"'];
  assert.equal(run(missing, 'x := data.test.p.b.r'), '[]');
});

test('a keyword right before a dot heads a ref, in a rule head and in a body', () => {
  for (const kw of ['as', 'contains', 'default', 'else', 'every', 'false', 'if', 'import', 'in', 'not',
    'null', 'package', 'some', 'true', 'with']) {
    const modules = [
      `package test\np if { ${kw}.foo == {"a"}; foo.${kw} == {"a"} }\n`
      + `${kw}.foo contains "a"\nfoo.${kw} contains "a"`,
    ];
    assert.equal(run(modules, 'x := data.test.p'), bound('x := data.test.p', 'true'), kw);
  }
  const scalarTerm = ['package test\nq := true.foo\ntrue.foo := 7'];
  assert.equal(run(scalarTerm, 'x := data.test.q'), bound('x := data.test.q', '7'));
  const scalarCall = ['package test\nq := false.foo(2)\nfalse.foo(x) := x + 1'];
  assert.equal(run(scalarCall, 'x := data.test.q'), bound('x := data.test.q', '3'));
  const afterContains = ['package test\np contains "a"\nin.foo contains "b"'];
  assert.equal(run(afterContains, 'x := data.test.in'), bound('x := data.test.in', '{"foo":["b"]}'));
});

test('a keyword rule after a rule whose value is a term heads its ref, the keyword itself stands', () => {
  for (const kw of ['else', 'if', 'default', 'import']) {
    for (const before of ['p := 1', 'p contains "a"', 'default p := 1']) {
      const assign = [`package test\n${before}\n${kw}.foo := 2`];
      assert.equal(run(assign, `x := data.test.${kw}`), bound(`x := data.test.${kw}`, '{"foo":2}'), `${before} / ${kw}`);
      const contains = [`package test\n${before}\n${kw}.foo contains "a"`];
      assert.equal(run(contains, `x := data.test.${kw}`), bound(`x := data.test.${kw}`, '{"foo":["a"]}'), `${before} / ${kw}`);
      const fn = [`package test\n${before}\n${kw}.foo(x) := x + 1`];
      assert.equal(run(fn, `x := data.test.${kw}.foo(1)`), bound(`x := data.test.${kw}.foo(1)`, '2'), `${before} / ${kw}`);
    }
  }
  const body = ['package test\np := 1 if { true } else := 2'];
  assert.equal(run(body, 'x := data.test.p'), bound('x := data.test.p', '1'));
  const objectBody = ['package test\np := 1 if {"a": 1}'];
  assert.equal(run(objectBody, 'x := data.test.p'), bound('x := data.test.p', '1'));
  const chain = ['package test\np if { true } else := 2'];
  assert.equal(run(chain, 'x := data.test.p'), bound('x := data.test.p', 'true'));
  const fallback = ['package test\ndefault p := 1\np := 2 if { false }'];
  assert.equal(run(fallback, 'x := data.test.p'), bound('x := data.test.p', '1'));
  const imported = ['package test\nimport data.x\np := 1'];
  assert.equal(run(imported, 'x := data.test.p'), bound('x := data.test.p', '1'));
});

test('errors: a builtin error is set aside unless strict, recursion propagates', () => {
  const builtin = ['package test\np[x].r := 1 if x := "a"\np[x].r := 1 / 0 if x := "b"'];
  assert.equal(run(builtin, 'x := data.test.p'), bound('x := data.test.p', '{"a":{"r":1}}'));
  assert.throws(
    () => run(builtin, 'x := data.test.p', { strict: true }),
    (err) => err.code === 'eval_builtin_error',
  );
  const recursive = ['package test\np[x].r := data.test.p if x := "a"'];
  assert.throws(
    () => run(recursive, 'x := data.test.p'),
    (err) => err.code === 'rego_recursion_error',
  );
});

test('a complete rule at the prefix of an object and a ref head keeps the conflict name', () => {
  const modules = ['package test\np := 1\np[x] := 1 if x := "a"\np[x].q := 1 if x := "a"'];
  assert.throws(
    () => run(modules, 'x := data.test.p'),
    (err) => err.code === 'rego_type_error'
      && err.message === 'conflicting rules data.test.p[x] found',
  );
});

test('a rule above an object and a ref head keeps the conflict name at their prefix', () => {
  for (const above of ['p := 1', 'p contains 1', 'p(x) := x', 'default p := 0\np := 1 if { false }']) {
    for (const [order, name] of [
      ['p.q[x] := 1 if x := "a"\np.q[y].r := 2 if y := "b"', 'x'],
      ['p.q[y].r := 2 if y := "b"\np.q[x] := 1 if x := "a"', 'y'],
    ]) {
      const modules = [`package test\n${above}\n${order}`];
      for (const query of ['x := data.test.p', 'x := data.test.p.q']) {
        assert.throws(
          () => run(modules, query),
          (err) => err.code === 'rego_type_error'
            && err.message === `conflicting rules data.test.p.q[${name}] found`,
          `${above} / ${order} / ${query}`,
        );
      }
    }
  }
  const split = [
    'package test.p\nq := 1',
    'package test\np.q[x] := 1 if x := "a"\np.q[y].r := 2 if y := "b"',
  ];
  assert.throws(
    () => run(split, 'x := data.test.p.q'),
    (err) => err.code === 'rego_type_error'
      && err.message === 'conflicting rules data.test.p.q[x] found',
  );
});

test('a complete rule under an object and a ref head still merges into it', () => {
  const modules = ['package test\np[x] := 1 if x := "a"\np[y].q := 2 if y := "b"\np.c := 3'];
  assert.equal(
    run(modules, 'x := data.test.p'),
    bound('x := data.test.p', '{"a":1,"b":{"q":2},"c":3}'),
  );
});
