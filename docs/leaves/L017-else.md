# L017-else: `else` chains on complete rules and functions

A definition with an `else` chain answers with the first branch that gives a value: its
own head first, then each `else` in order. A branch gives a value when its body holds
and its head term is defined under some body environment; a branch with no head value
gives `true`, and a defined `false` stops the chain. A body that never holds, a head
undefined under every body environment leave the branch undefined, so the next `else`
is tried. A builtin error the query does not make strict is set aside per argument
combination at the call itself: that combination is undefined and the next is still
tried, in the head and in the body alike, so the branch falls through only when no
combination gives it a value. A nested rule's
conflict, recursion and a strict builtin error propagate instead of falling through.
When no branch gives a value the definition is undefined, and only then does a
`default` answer. Definitions of one rule or function, chains included, must still
agree on one value or the answer is `eval_conflict_error`.

`src/lang/else.js` registers the rule kind `else`: `values(rule, env, args, accepts)`,
the chain's values under the environment a function's argument patterns matched, called
by `definitionValues` in `src/core/definitions.js` once a definition's own head gave
nothing the caller accepts. Complete rules are computed by L007-complete, whose walk
stops at the first `else`; this leaf wraps the context cache's `set` (as L008-default
does) and recomputes a complete rule set holding a chain whole before its value is
kept, agreeing on one value through `agreedValue` in `src/core/definitions.js`. That
file's `builtinCall`, registered by this leaf in front of a call's evaluation, binds
each argument combination to variables fresh to that call and runs the call on
those, so a non-strict builtin error ends only its own combination and a builtin
nested in a later argument cannot rebind an earlier one; a strict error, a nested
conflict and recursion still propagate.
