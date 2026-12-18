// L061-sprintf: sprintf: Go's fmt verbs, flags, width and precision over Rego values (DESIGN.md "Leaves").
// Expected outcomes are OPA v1.23.0's: each argument is converted to a Go value (an integer text an int64 or a
// *big.Int past it, a fraction or exponent text a float64 or its own text past float64, a string itself, every
// other value its Rego text) and fmt.Sprintf does the rest, bad verbs and all.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { rego } from '../src/index.js';

// sprintf(format, args) with the arguments as JSON text, so a number keeps the text written here.
const run = (format, args = '[]', strict) => {
  const input = `{"f":${JSON.stringify(format)},"a":${args}}`;
  const out = JSON.parse(rego({ modules: [], query: 'sprintf(input.f, input.a) = x', input, strict }));
  return out.map((row) => row.bindings.x);
};
const one = (format, args) => run(format, args)[0];

test('the examples of examples/L061-sprintf.json that this tree can run', () => {
  const cases = JSON.parse(readFileSync(new URL('../examples/L061-sprintf.json', import.meta.url), 'utf8'));
  let ran = 0;
  for (const c of cases) {
    let out;
    try {
      out = JSON.parse(rego({ modules: c.modules, query: c.query, data: c.data, input: c.input, strict: c.strict }));
    } catch (err) {
      // A case needing a leaf that has not landed yet (sum, ceil), or the `.0` literal the parser does not
      // read yet, is not this leaf's to pass.
      if (err.code === 'spec_rego_not_implemented' || err.code === 'rego_parse_error') continue;
      throw err;
    }
    assert.deepEqual(out.map((row) => row.bindings), c.expect.result, c.id);
    ran += 1;
  }
  assert.ok(ran >= 15, `only ${ran} examples ran`);
});

test('conversion of the arguments, as OPA converts them', () => {
  assert.equal(one('%d', '[5]'), '5');
  assert.equal(one('%d', '[9223372036854775807]'), '9223372036854775807');
  assert.equal(one('%d', '[9223372036854775808]'), '9223372036854775808'); // a *big.Int
  assert.equal(one('%s', '[123456789123456789123]'), '123456789123456789123');
  assert.equal(one('%T %T %T %T', '[5, 9223372036854775808, 1.5, "x"]'), 'int64 *big.Int float64 string');
  assert.equal(one('%v', '[1.0]'), '1'); // a fraction text is a float64
  assert.equal(one('%d', '[1.0]'), '%!d(float64=1)');
  assert.equal(one('%v', '[1e2]'), '100');
  assert.equal(one('%v', '[2e308]'), '2e308'); // past float64: the number's own text
  assert.equal(one('%v', '[1e-400]'), '0'); // underflow is no error in Go's ParseFloat
  assert.equal(one('%s', '[true]'), 'true'); // every other value is its Rego text
  assert.equal(one('%v', '[null]'), 'null');
  const composite = JSON.parse(rego({
    modules: ['package test\np := sprintf("%v", [[1, "a", {"b": {2, 1}}]])'],
    query: 'data.test.p = x',
  }));
  assert.equal(composite[0].bindings.x, '[1, "a", {"b": {1, 2}}]');
  assert.equal(one('%q', '[[1, 2]]'), '"[1, 2]"');
  assert.equal(one('%t', '[true]'), '%!t(string=true)');
});

test('integer verbs, flags, width and precision', () => {
  assert.equal(one('%02d', '[5]'), '05');
  assert.equal(one('%-6d|', '[42]'), '42    |');
  assert.equal(one('%+d % d', '[5, 5]'), '+5  5');
  assert.equal(one('%#x %#X %#o %#b %O', '[255, 255, 8, 5, 8]'), '0xff 0XFF 010 0b101 0o10');
  assert.equal(one('%#O', '[8]'), '0o010');
  assert.equal(one('%.5d', '[42]'), '00042');
  assert.equal(one('%.0d|', '[0]'), '|');
  assert.equal(one('%5.0d|', '[0]'), '     |');
  assert.equal(one('%08.3d', '[-5]'), '    -005');
  assert.equal(one('%c%q%U %#U', '[65, 65, 65, 65]'), "A'A'U+0041 U+0041 'A'");
  assert.equal(one('%c', '[-1]'), '�');
  assert.equal(one('%x', '[9223372036854775808]'), '8000000000000000');
  assert.equal(one('%#08x', '[255]'), '0x000000ff');
});

test('float verbs, exact rounding, shortest digits', () => {
  assert.equal(one('%f %3.1f %.3f', '[0.0, 100.0, 0.0]'), '0.000000 100.0 0.000');
  assert.equal(one('%.2f', '[3.1415]'), '3.14');
  assert.equal(one('%.0f %.0f %.0f', '[0.5, 1.5, 2.5]'), '0 2 2'); // half to even
  assert.equal(one('%v %v %v', '[1e21, 1e-5, 0.30000000000000004]'), '1e+21 1e-05 0.30000000000000004');
  assert.equal(one('%g %g %#g', '[100000.0, 1000000.0, 1.5]'), '100000 1e+06 1.50000');
  assert.equal(one('%e %E', '[12345.678, 12345.678]'), '1.234568e+04 1.234568E+04');
  assert.equal(one('%x %.3x %b', '[1.5, 1.5, 1.5]'), '0x1.8p+00 0x1.800p+00 6755399441055744p-52');
  assert.equal(one('%08.2f', '[-1.5]'), '-0001.50');
  assert.equal(one('%v', '[-0.0]'), '-0');
  assert.equal(one('%.20f', '[0.1]'), '0.10000000000000000555');
});

test('string verbs count code points, %x counts bytes', () => {
  assert.equal(one('%5.1s|', '["日本"]'), '    日|');
  assert.equal(one('%.3s', '["日本語日"]'), '日本語');
  assert.equal(one('%x %.1x %.2X', '["日", "日", "éa"]'), 'e697a5 e6 C3A9');
  assert.equal(one('% x %# x', '["ab", "ab"]'), '61 62 0x61 0x62');
  assert.equal(one('%q %+q %#q', '["a\\nb", "é", "abc"]'), '"a\\nb" "\\u00e9" `abc`');
  assert.equal(one('%-05s|', '["hi"]'), 'hi   |');
  assert.equal(one('%#v %+v %.2v', '["hello", "hello", "hello"]'), '"hello" hello he');
});

test('indexes, star width and precision, missing and extra arguments', () => {
  assert.equal(one('%[2]d %d', '[10, 20, 30]'), '20 30');
  assert.equal(one('%[3]*.[2]*[1]f', '[1.5, 2, 8]'), '    1.50');
  assert.equal(one('%*d|', '[5, 42]'), '   42|');
  assert.equal(one('%*d|', '[-5, 42]'), '42   |');
  assert.equal(one('%.*f', '[2, 1.5]'), '1.50');
  assert.equal(one('%d %d', '[5]'), '5 %!d(MISSING)');
  assert.equal(one('hi', '[5]'), 'hi%!(EXTRA int64=5)');
  assert.equal(one('%d', '[5, "x", 1.5, 9223372036854775808]'), '5%!(EXTRA string=x, float64=1.5, *big.Int=9223372036854775808)');
  assert.equal(one('%', '[]'), '%!(NOVERB)');
  assert.equal(one('%%', '[5]'), '%%!(EXTRA int64=5)');
  assert.equal(one('%[3]d', '[1, 2]'), '%!d(BADINDEX)');
  assert.equal(one('%[x]d %d', '[1, 2]'), '%!d(BADINDEX) 1');
  assert.equal(one('%[2]5d', '[1, 2]'), '%!d(BADINDEX)');
  assert.equal(one('%*d', '["wide", 5]'), '%!(BADWIDTH)5');
  assert.equal(one('%.*f', '[-2, 1.5]'), '%!(BADPREC)1.500000');
  assert.equal(one('%99999999999999999999d', '[1]'), '%!(NOVERB)%!(EXTRA int64=1)');
});

test('bad verbs print the type and the value under the directive flags', () => {
  assert.equal(one('%d', '["hi"]'), '%!d(string=hi)');
  assert.equal(one('%s', '[5]'), '%!s(int64=5)');
  assert.equal(one('%5w', '[-5]'), '%!w(int64=   -5)');
  assert.equal(one('%#w', '["hi"]'), '%!w(string="hi")');
  assert.equal(one('%q', '[9223372036854775808]'), '%!q(big.Int=9223372036854775808)');
  assert.equal(one('%w', '[-9223372036854775809]'), '%!w(*big.Int=&{true [9223372036854775809]})');
  assert.equal(one('%#w', '[9223372036854775808]'), '%!w(*big.Int=&big.Int{neg:false, abs:big.nat{0x8000000000000000}})');
  assert.equal(one('%p', '[5]'), '%!p(int64=5)');
});

test('operand errors are OPA\'s, undefined when not strict', () => {
  const fails = (input, code, message) => {
    assert.throws(
      () => rego({ modules: [], query: 'sprintf(input.f, input.a) = x', input, strict: true }),
      (err) => err.code === code && err.message === message,
    );
  };
  fails('{"f":1,"a":[]}', 'eval_type_error', 'sprintf: operand 1 must be string but got number');
  fails('{"f":"%d","a":5}', 'eval_type_error', 'sprintf: operand 2 must be array but got number');
  assert.deepEqual(run('%d', '5'), []); // not strict: undefined, no result
});
