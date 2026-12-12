// L017-else: `else` chains on complete rules and functions (DESIGN.md "Rules and documents").
//
// A definition with an `else` chain answers with the first branch that gives a value: the
// definition's own head first, then each `else` in order. A branch gives a value when its
// body holds and its head term is defined under some body environment (a branch with no
// head value gives `true`); a body that never holds, a head that is undefined under every
// body environment, and a builtin error the query does not make strict all leave the
// branch undefined, so the next `else` is tried. A builtin error is set aside per
// argument combination at the call itself (core/definitions.js builtinCall, registered
// below), so one combination's error never ends the branch while a later combination
// still answers. A defined `false` is a value and stops the chain. Any other error (a
// nested rule's conflict, recursion, a strict builtin error) propagates: it never falls
// through to an `else`. When no branch gives a value the definition is undefined, and
// only then does a `default` answer.
//
// Functions reach the chain through core/definitions.js: `definitionValues` calls this
// leaf's `values` once the definition's own head gave nothing the caller accepts, with
// the environment its argument patterns matched, so an `else` branch reads the function's
// arguments and declares its own locals in its body as the first branch does. A branch
// is itself a definition with its own chain, so `values` is `definitionValues` of the
// first `else` branch, whose own head-or-chain answer is the chain's.
//
// Complete rules are computed by L007-complete, whose definition walk stops at the first
// `else` and only when the body never held. So, as L008-default does for defaults, this
// leaf stands in front of a ref evaluation and wraps the context cache's `set`: a complete
// rule set holding an `else` chain is recomputed whole (every definition, its full chain,
// agreeing on one value or the conflict error) before its value is kept, which also
// raises the conflict a later branch or a head that is undefined in favour of its `else`
// creates. A rule set with no chain keeps the value it was handed, and a chain that
// gives nothing keeps it too, so a default already substituted for an undefined rule
// set stands.

import { agreedValue, builtinCall, builtinLiteral, definitionValues } from '../core/definitions.js';
import { Env } from '../core/env.js';
import { intercept } from '../core/eval.js';
import { defineRule } from '../core/registry.js';
import { refPathText } from '../core/text.js';

/**
 * The values of `rule`'s `else` chain under `env`: the first branch's own answer, its
 * head or its chain in turn. `args` is a function's argument values, already matched
 * into `env` by the caller; a value `accepts` refuses counts as not given.
 */
function* values(rule, env, args = null, accepts = () => true) {
  if (rule.else !== null) yield* definitionValues(rule.else, env, args, accepts);
}

defineRule('else', { values });

// A builtin call's error is set aside per argument combination, never ending a branch
// (or a body, or a negation) while a later combination still answers.
intercept('node', 'Call', (call, env, next) => builtinCall(call, env, next));
intercept('literal', 'Expr', (literal, env, next) => builtinLiteral(literal, env, next));

// The whole value of a complete rule set with an `else` chain, or `fallback` when no
// definition gives one; definitions that disagree are the conflict error.
function corrected(ruleSet, fallback, ctx) {
  if (ruleSet.kind !== 'complete' || !ruleSet.rules.some((rule) => rule.else !== null)) return fallback;
  const what = `rule ${refPathText(ruleSet.path)} produced conflicting values`;
  return agreedValue(ruleSet, what, ctx, (rule) => definitionValues(rule, Env.of(ctx))) ?? fallback;
}

const wrapped = new WeakSet();

// Makes the cache of `ctx` keep a complete rule set's whole-chain value (above).
function answerChains(ctx) {
  const { cache } = ctx;
  if (wrapped.has(cache)) return;
  wrapped.add(cache);
  const keep = cache.set.bind(cache);
  cache.set = (ruleSet, value) => keep(ruleSet, corrected(ruleSet, value, ctx));
}

intercept('node', 'Ref', (ref, env, next) => {
  answerChains(env.ctx);
  return next();
});
