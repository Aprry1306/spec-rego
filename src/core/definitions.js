// What the definitions of one rule or function give (DESIGN.md "Rules and documents"): each definition's values, the
// one value they must agree on or OPA's conflict error, and the parts other leaves own, an `else` chain (L017-else)
// and the `default` (L008-default). Until those two land, a chain answers with its first branch alone and a default
// only beside other definitions, as the evaluation core reads them.

import { catalogueEntry } from './catalogue.js';
import { Env } from './env.js';
import { CODES, RegoError, regoError } from './errors.js';
import { evalBody, evaluate } from './eval.js';
import { landedRule } from './landed.js';
import { specialOf } from './registry.js';
import { textOf } from './text.js';
import { equal, holds } from './value.js';

// A conflict error lists at most this many values, and quotes at most this many characters of each.
const LISTED = 10;
const QUOTED = 80;

const BUILT = new Set(['ArrayTerm', 'ObjectTerm', 'SetTerm', 'Call']);

/**
 * Sets a builtin's error aside (DESIGN.md "Errors"): not strict, the call that raised it
 * is undefined for that argument combination and evaluation goes on; strict, the error
 * stops the query as itself. An error already set aside by the evaluation core is not
 * recorded twice. Every other RegoError (a nested rule's conflict, recursion, a merge
 * error) passes straight through, so it never falls through to an `else` or a `default`.
 */
export function setAside(ctx, err) {
  const codes = [CODES.evalType, CODES.evalBuiltin];
  if (!(err instanceof RegoError) || !codes.includes(err.code)) throw err;
  if (ctx.builtinErrors.at(-1) !== err) ctx.builtinErrors.push(err);
  if (ctx.strict) throw err;
}

// The [value, env] pairs of `run()`, a builtin error set aside instead of ending the
// pairs already given. Each step is asked for apart from the yield, so an error the
// consumer raises on a pair is never mistaken for the builtin's own.
function* guardedPairs(ctx, run) {
  const it = run()[Symbol.iterator]();
  try {
    for (;;) {
      let step;
      try {
        step = it.next();
      } catch (err) {
        setAside(ctx, err);
        return;
      }
      if (step.done) return;
      yield step.value;
    }
  } finally {
    it.return?.();
  }
}

// How many builtin calls have bound their arguments so far, in this process: the
// source of each call's own variable names below. It only ever grows, so no two
// calls share a name, however their envs overlap.
let builtinCalls = 0;

// The envs of every combination of `terms`' values, left to right, each combination's
// values bound to `names` in the env it yields, over whatever the terms themselves
// bound on the way.
function* combinations(terms, names, env, index = 0) {
  if (index === terms.length) {
    yield env;
    return;
  }
  for (const [value, e] of evaluate(terms[index], env)) {
    yield* combinations(terms, names, e.bind(names[index], value), index + 1);
  }
}

/**
 * The [value, env] pairs of a builtin `call`, one argument combination at a time: a
 * builtin error the query does not make strict leaves that combination undefined and
 * the next combination is still tried, as OPA's evalBuiltin does it. The evaluation
 * core already answers so for the builtins it calls through the catalogue, but its
 * simple builtins (div, rem, …) throw out of the iteration, killing every later
 * combination; so each combination is bound to fresh variables first and the call is
 * run on those, where its error can only end that combination. The variables are
 * this call's alone (`$builtin<call>_<argument>`, the call numbered as it starts):
 * a builtin nested in a later argument, a sibling call sharing the env this one
 * yields, and a recursive call all bind names of their own, so none of them can
 * rebind an argument this call already bound. `next` is the call's
 * own evaluation, as an intercept hands it over. A call that is no plain builtin call
 * (a function, a special such as `assign`/`eq`, an unknown name, a wrong arity) is
 * handed to `next` untouched.
 */
export function* builtinCall(call, env, next) {
  const name = call.target?.kind === 'builtin' ? call.target.name : null;
  const entry = name === null ? undefined : catalogueEntry(name);
  if (entry === undefined || specialOf(name) !== undefined
    || (call.args.length !== entry.arity && call.args.length !== entry.arity + 1)) {
    yield* next();
    return;
  }
  const inputs = call.args.slice(0, entry.arity);
  const ground = inputs.every((term) => term.kind === 'Scalar'
    || (term.kind === 'Var' && env.isBound(term.name)));
  if (ground) {
    yield* guardedPairs(env.ctx, next);
    return;
  }
  const id = builtinCalls++;
  const names = inputs.map((_, i) => `$builtin${id}_${i}`);
  const vars = names.map((name) => ({ kind: 'Var', name, text: name }));
  const bound = { ...call, args: [...vars, ...call.args.slice(entry.arity)] };
  for (const e of combinations(inputs, names, env)) {
    yield* guardedPairs(e.ctx, () => evaluate(bound, e));
  }
}

/**
 * The envs of a body literal that is a plain builtin call, through builtinCall above:
 * the evaluation core runs its simple builtins straight from the literal, past any
 * call intercept, so a literal of that shape is evaluated as the term it is and holds
 * where its value holds. Every other literal is handed to `next` untouched.
 */
export function* builtinLiteral(literal, env, next) {
  const term = literal.term;
  const plain = literal.kind === 'Expr' && term?.kind === 'Call'
    && term.target?.kind === 'builtin' && specialOf(term.target.name) === undefined;
  if (!plain) {
    yield* next();
    return;
  }
  for (const [value, e] of evaluate(term, env)) if (holds(value)) yield e;
}

/**
 * The values of `rule`'s head under each env of its body: `true` for a head without one.
 * A builtin error is set aside per argument combination at the call itself
 * (builtinCall above), so a head or body that errors under one combination still
 * answers under the next; an error that reaches here from elsewhere in the head or
 * body ends that head or body with the values already given.
 */
export function* headValues(rule, env) {
  try {
    for (const e of evalBody(rule.body, env)) {
      if (rule.value === null) yield true;
      else {
        try {
          for (const [value] of evaluate(rule.value, e)) yield value;
        } catch (err) {
          setAside(env.ctx, err);
        }
      }
    }
  } catch (err) {
    setAside(env.ctx, err);
  }
}

// Before L017-else lands: the first branch alone, and only when the rule's own body does not hold.
function* firstBranch(rule, env) {
  const branch = rule.else;
  const reduced = branch.ref.path.length >= 2 || (!branch.assign && BUILT.has(branch.value?.kind));
  if (reduced || !evalBody(rule.body, env).next().done) return;
  yield* headValues(branch, env);
}

/** The `accepts` of a caller that takes every value. */
export const anyValue = () => true;

/**
 * The values the definition `rule` gives under `env` (the Env its body starts from): its head's, or, when it gives
 * none, its `else` chain's. `args` are a function's argument values; a value `accepts(value)` refuses, one a call's
 * output cannot take, counts as not given.
 */
export function* definitionValues(rule, env, args = null, accepts = anyValue) {
  let defined = false;
  for (const value of headValues(rule, env)) {
    if (!accepts(value)) continue;
    defined = true;
    yield value;
  }
  if (defined || rule.else === null) return;
  const chain = landedRule('else', 'values') ?? firstBranch;
  for (const value of chain(rule, env, args, accepts)) if (accepts(value)) yield value;
}

/** The value of `ruleSet`'s default under `ctx`, or undefined. */
export function defaultValue(ruleSet, ctx) {
  const rule = ruleSet.default;
  if (rule === null) return undefined;
  const value = landedRule('default', 'value');
  if (value !== undefined) return value(ruleSet, ctx);
  const reduced = ruleSet.rules.length === 0 || !rule.assign || rule.value === null || rule.ref.path.length >= 2;
  return reduced ? undefined : headValues(rule, Env.of(ctx)).next().value;
}

function constantOf(term) {
  if (term === null) return true;
  return term.kind === 'Scalar' ? term.value : undefined;
}

// Whether every definition, its chain included, has the one constant as its value: the first answer settles it, and
// what the bodies after it would do is never seen (OPA's early exit).
function settledByFirst(rules) {
  const constant = constantOf(rules[0]?.value ?? null);
  const same = (rule) => {
    const own = constantOf(rule.value);
    return own !== undefined && equal(own, constant) && (rule.else === null || same(rule.else));
  };
  return constant !== undefined && rules.every(same);
}

// A value as an error quotes it: its text on one line, runs of spaces made one, cut to QUOTED characters.
function quoted(value) {
  const text = [...textOf(value).replace(/ {2,}/g, ' ')];
  return text.length > QUOTED ? `${text.slice(0, QUOTED).join('')}...` : text.join('');
}

// The first value found and, for each rule, the first value it gives that differs from it: at most LISTED of them,
// and whether there are more. The search starts over once a conflict is certain: a builtin's error on the way is
// nobody's answer any more, and any other error only ends the list.
function conflicting(rules, ctx, valuesOf) {
  const found = [];
  const { strict, builtinErrors } = ctx;
  const errors = builtinErrors.length;
  ctx.strict = false;
  try {
    for (const rule of rules) {
      for (const value of valuesOf(rule)) {
        if (found.length > 0 && equal(value, found[0].value)) continue;
        if (found.length === LISTED) return { found, more: true };
        found.push({ value, rule });
        if (found.length > 1) break;
      }
    }
  } catch (err) {
    if (!(err instanceof RegoError)) throw err;
  } finally {
    ctx.strict = strict;
    builtinErrors.length = errors;
  }
  return { found, more: false };
}

function conflictError(what, { found, more }) {
  const lines = found.map(({ value, rule }) => `\n  ${quoted(value)} at module-${rule.module}.rego:${rule.line}`);
  return regoError(CODES.evalConflict, `${what}:${lines.join('')}${more ? '\n  ...' : ''}`);
}

/**
 * The one value of `ruleSet`'s definitions under `ctx`, or undefined when none gives any. `valuesOf(rule)` iterates
 * the values of a definition. Definitions that disagree are an eval_conflict_error: `what` (the rule or function),
 * then each value that takes part and the place of the rule that gives it.
 */
export function agreedValue(ruleSet, what, ctx, valuesOf) {
  const settled = settledByFirst(ruleSet.rules);
  let agreed;
  for (const rule of ruleSet.rules) {
    for (const value of valuesOf(rule)) {
      if (settled) return value;
      if (agreed === undefined) agreed = value;
      else if (!equal(value, agreed)) throw conflictError(what, conflicting(ruleSet.rules, ctx, valuesOf));
    }
  }
  return agreed;
}
