// L018-ref-heads: General ref heads: `p.q[x].r := v`, `a.b contains x`, variables anywhere
// in a head (DESIGN.md "Rules and documents").
//
// A ref rule set sits at the ground prefix of its heads (`p.q` for `p.q[x].r`) and defines
// the object under it: each definition, for every environment of its body and every value
// of its head terms, defines one nested path, a whole value at its end or, for `contains`,
// one element of the set there. Head terms are read as OPA rewrites them, the dynamic ones
// (a ref, a call) first, so a variable a head ref binds (`p[input.xs[i]].r := i`) is bound
// for the rest of the head. The documents under the rule set merge into the same object:
// a child partial set unions with a set leaf, a child partial object or ref head merges
// key by key, an intermediate node's extent merges, and a complete rule's whole value
// stands only when everything defined under it is already in it. Two definitions that
// disagree at one path are the `object keys must be unique` conflict. A partial-object
// rule at the same ground prefix (`p[y] := 2` beside `p[x].r := 1`) defines the same
// object, so `prepare` reads it as the ref head it is before the tree is built; a set, a
// complete rule or a function at that prefix is still the conflicting-rules error.
//
// The value is whole, as the design's rule evaluators have it: reading any part of it
// computes it, a conflict anywhere in it included. It is kept in the context's cache, as
// the other rule kinds are: this leaf stands in front of a ref evaluation and teaches the
// cache to answer a ref rule set, which the evaluation core otherwise refuses as this
// leaf's stub. A builtin error in a definition is set aside, the entries it already gave
// standing and the rest of that definition left, unless the query makes it strict; every
// other error propagates.
//
// A keyword right before `.` heads a ref (`else.foo contains "a"`, `true.foo == 1`): the
// registry's reading re-marks such a word a name (core/registry.js), reached at a body
// literal and at a terminator keyword after a term (core/syntax.js), and keyword.js reads
// the literal and the scalar-keyword term the parser core decides before that reading runs.
// A `default.foo` or `import.foo` rule first in its module or after an import, and an
// `as.foo` rule after an import with no alias, still fail to parse: no term or syntax
// entry precedes the parser core's dispatch there (docs/leaves/L018-ref-heads.md).

import { treeNodeAt } from '../compiler/modules.js';
import { Env } from '../core/env.js';
import { CODES, RegoError, regoError } from '../core/errors.js';
import { evalBody, intercept } from '../core/eval.js';
import { defineLiteralFallback, defineRule, defineSyntax } from '../core/registry.js';
import { spelling } from '../core/respell.js';
import { headValues as headTermValues } from '../core/rule-values.js';
import { refPathText } from '../core/text.js';
import { keyOf } from '../core/value.js';
import { nodeDocument } from '../eval/eval/rules.js';
import { parseExpressionLiteral, parseKeywordDot } from './ref-heads/keyword.js';
import { entriesNode, insert, materialize, objectNode, setNode, valueNode } from './ref-heads/trie.js';

// The ground prefix a rule's head stands at: its package, its name and its ground
// segments, by value.
function groundOf(mod, rule) {
  const ground = [...mod.package.path.map((seg) => seg.value), rule.ref.head.name];
  for (const seg of rule.ref.path) {
    if (seg.kind !== 'Scalar') break;
    ground.push(seg.value);
  }
  return ground;
}

// A partial-object rule beside a general ref head at one ground prefix defines the same
// object, its key the last segment of its head: read it as a ref head, its key term now
// only that segment, before the rule tree groups the two kinds apart. Where a complete
// rule, a set, a function or a default stands at the same prefix, the prefix is the
// conflicting-rules error, named for the partial-object rule (`conflicting rules
// data.test.p[x] found` beside a complete `p`): reading the object rule as a ref head
// there would name the prefix alone, so it keeps its kind and the error stands as written.
// The same holds where such a rule stands at a prefix above the object and the ref head
// (`p := 1` above `p.q[x]` and `p.q[y].r`): the error is named for the object rule at
// its own prefix, and reading it as a ref head would lose that error to the ancestor's
// value or to an undefined-ref reading of the child.
function prepare(program) {
  const entries = [];
  const groups = new Map();
  for (const mod of program.modules) {
    for (const rule of mod.rules) {
      const ground = groundOf(mod, rule);
      entries.push({ rule, ground });
      const key = JSON.stringify(ground.map(keyOf));
      let group = groups.get(key);
      if (group === undefined) {
        group = { ground, rules: [] };
        groups.set(key, group);
      }
      group.rules.push(rule);
    }
  }
  const above = (ground, prefix) => prefix.length < ground.length
    && prefix.every((seg, i) => keyOf(seg) === keyOf(ground[i]));
  for (const group of groups.values()) {
    const { rules } = group;
    if (!rules.some((rule) => rule.kind === 'ref' && !rule.default)) continue;
    if (rules.some((rule) => rule.default || (rule.kind !== 'ref' && rule.kind !== 'object'))) continue;
    if (entries.some(({ rule, ground }) => (rule.default
      || (rule.kind !== 'ref' && rule.kind !== 'object')) && above(group.ground, ground))) continue;
    for (const rule of rules) {
      if (rule.kind === 'object') {
        rule.kind = 'ref';
        rule.key = null;
      }
    }
  }
}

// For the compile checks' second reading (core/respell.js): a `contains` element is a head
// term as the segments and the value are, so a variable its ref binds (`p[q].r contains
// input.o[q]`) is bound in the body the check reads, as OPA's own rewrite binds it.
function spellContainsKey(program) {
  for (const mod of program.modules) {
    for (const rule of mod.rules) {
      if (rule.kind !== 'ref' || rule.key === null) continue;
      const term = { kind: 'ArrayTerm', text: rule.key.text, items: [rule.key] };
      rule.body = [...rule.body, { kind: 'Expr', text: rule.key.text, term, negated: false, with: [] }];
    }
  }
}

// The [path, leaf] entries one definition gives: the values of its remaining head segments,
// and the set element or whole value at their end (`true` for a head with no value).
function* ruleEntries(rule, ctx) {
  const ground = rule.ref.path.findIndex((seg) => seg.kind !== 'Scalar');
  const segments = rule.ref.path.slice(ground < 0 ? rule.ref.path.length : ground);
  const terms = [...segments, ...(rule.key !== null ? [rule.key] : rule.value !== null ? [rule.value] : [])];
  for (const env of evalBody(rule.body, Env.of(ctx))) {
    for (const values of headTermValues(terms, env)) {
      const leaf = rule.key !== null
        ? setNode([values[values.length - 1]])
        : valueNode(rule.value !== null ? values[values.length - 1] : true);
      yield [values.slice(0, segments.length), leaf];
    }
  }
}

// One definition's entries into the trie `root`, a builtin error set aside as above.
function insertRule(root, rule, ctx) {
  try {
    for (const [path, leaf] of ruleEntries(rule, ctx)) insert(root, path, leaf);
  } catch (err) {
    const builtin = err instanceof RegoError
      && (err.code === CODES.evalType || err.code === CODES.evalBuiltin);
    if (!builtin) throw err;
    if (ctx.builtinErrors.at(-1) !== err) ctx.builtinErrors.push(err);
    if (ctx.strict) throw err;
  }
}

// The document of the tree node `node`, merged into the trie `root` at `prefix`: an
// intermediate node's extent key by key, a partial set as the set it is, a partial object
// by its keys, a ref head by its own trie, a complete rule as its whole value. A function
// is no document, and an undefined complete rule leaves nothing, its children shadowed.
function mergeChild(root, node, ctx, prefix) {
  if (node.rules === null) {
    insert(root, prefix, objectNode());
    for (const child of node.children.values()) mergeChild(root, child, ctx, [...prefix, child.key]);
    return;
  }
  const rs = node.rules;
  if (rs.kind === 'function') return;
  if (rs.kind === 'ref') {
    insert(root, prefix, trieOf(rs, ctx));
    return;
  }
  const value = nodeDocument(node, ctx);
  if (value === undefined) return;
  if (rs.kind === 'set') insert(root, prefix, setNode(value.values()));
  else if (rs.kind === 'object') insert(root, prefix, entriesNode(value));
  else insert(root, prefix, valueNode(value));
}

// One trie and one computation stack per context, as the other rule kinds keep theirs.
const tries = new WeakMap();
const active = new WeakMap();

function perContext(store, ctx, make) {
  let held = store.get(ctx);
  if (held === undefined) {
    held = make();
    store.set(ctx, held);
  }
  return held;
}

// The trie of the ref rule set `rs` under `ctx`: its definitions' entries, the documents
// under it merged in, and the whole checked by materialising it once.
function trieOf(rs, ctx) {
  const held = perContext(tries, ctx, () => new Map());
  if (held.has(rs)) return held.get(rs);
  const stack = perContext(active, ctx, () => []);
  const at = stack.indexOf(rs);
  if (at !== -1) {
    const cycle = [...stack.slice(at), rs].map((s) => refPathText(s.path)).join(' -> ');
    throw regoError(CODES.recursion, `rule ${refPathText(rs.path)} is recursive: ${cycle}`);
  }
  stack.push(rs);
  try {
    const root = objectNode();
    for (const rule of rs.rules) insertRule(root, rule, ctx);
    const node = treeNodeAt(ctx.program.tree, rs.path);
    for (const child of node?.children.values() ?? []) mergeChild(root, child, ctx, [child.key]);
    materialize(root);
    held.set(rs, root);
    return root;
  } finally {
    stack.pop();
  }
}

/** The whole value of the ref rule set `rs` under `ctx`, cached on the context. */
function refValue(rs, ctx) {
  if (ctx.cache.has(rs)) return ctx.cache.get(rs);
  const value = materialize(trieOf(rs, ctx));
  ctx.cache.set(rs, value);
  return value;
}

defineRule('ref', { value: refValue, prepare });
defineLiteralFallback(parseExpressionLiteral);
defineSyntax('infix', '.', parseKeywordDot);
spelling(spellContainsKey);

// The evaluation core asks the context's cache for a rule set's value and computes the
// kinds it knows itself; a ref rule set is answered here, once, and kept there.
const answered = new WeakSet();

function answerRefHeads(ctx) {
  const { cache } = ctx;
  if (answered.has(cache)) return;
  answered.add(cache);
  const has = cache.has.bind(cache);
  const set = cache.set.bind(cache);
  cache.has = (rs) => {
    if (has(rs)) return true;
    if (rs === null || typeof rs !== 'object' || rs.kind !== 'ref') return false;
    set(rs, materialize(trieOf(rs, ctx)));
    return true;
  };
}

intercept('node', 'Ref', (ref, env, next) => {
  answerRefHeads(env.ctx);
  return next();
});
