// Matching a parsed glob pattern (pattern.js) against a string, for L079-glob: the
// whole string must match, a `*` and a `?` never take a separator character, a `**`
// takes anything, and a class and a literal are not limited by the separators at all.
// Characters are Unicode code points.
//
// The terms compile to a small nondeterministic automaton -- one state per term, an
// epsilon edge for entering or leaving an alternative -- and the string runs through
// it a character at a time, keeping every state the pattern could be in. Both the
// compilation and the run are iterative, with explicit stacks, so a pattern of
// thousands of terms or a thousand nested alternatives matches without overflowing
// the call stack, and the work stays proportional to states times characters: there
// is no backtracking split for a run of wildcards to blow up.

function classMatches(term, ch) {
  const inside = term.list !== null
    ? term.list.has(ch)
    : ch.codePointAt(0) >= term.lo.codePointAt(0) && ch.codePointAt(0) <= term.hi.codePointAt(0);
  return inside !== term.negated;
}

function transitionMatches(transition, ch, separators) {
  switch (transition.kind) {
    case 'char': return transition.ch === ch;
    case 'single':
    case 'any': return !separators.has(ch);
    case 'super': return true;
    case 'class': return classMatches(transition.term, ch);
    default: return false;
  }
}

// The pattern flattened to leaf terms and the grouping tokens of its alternatives:
// an `alt` term becomes `(`, its alternatives separated by `|`, then `)`. The walk
// is an explicit stack, so nesting depth costs heap, not call stack.
function flatten(terms) {
  const tokens = [];
  const stack = terms.map((term) => ({ term })).reverse();
  while (stack.length > 0) {
    const item = stack.pop();
    if (item.token !== undefined) {
      tokens.push(item.token);
    } else if (item.term.kind === 'alt') {
      stack.push({ token: ')' });
      const { alternatives } = item.term;
      for (let i = alternatives.length - 1; i >= 0; i -= 1) {
        for (let j = alternatives[i].length - 1; j >= 0; j -= 1) {
          stack.push({ term: alternatives[i][j] });
        }
        if (i > 0) stack.push({ token: '|' });
      }
      stack.push({ token: '(' });
    } else {
      tokens.push(item.term);
    }
  }
  return tokens;
}

// The automaton under construction: states with epsilon edges and labelled edges.
class Automaton {
  constructor() {
    this.states = [];
  }

  state() {
    this.states.push({ epsilon: [], transitions: [] });
    return this.states.length - 1;
  }

  link(from, to) {
    this.states[from].epsilon.push(to);
  }

  // A fragment matching one leaf term: a chain for a literal's characters, a
  // self-loop with an epsilon exit for a wildcard (zero characters or more), and
  // one labelled edge for anything else.
  leaf(term) {
    const start = this.state();
    if (term.kind === 'any' || term.kind === 'super') {
      const end = this.state();
      this.states[start].transitions.push({ kind: term.kind, term, to: start });
      this.link(start, end);
      return { start, end };
    }
    let current = start;
    const steps = term.kind === 'text'
      ? [...term.text].map((ch) => ({ kind: 'char', ch }))
      : [{ kind: term.kind, term }];
    for (const step of steps) {
      const next = this.state();
      this.states[current].transitions.push({ ...step, to: next });
      current = next;
    }
    return { start, end: current };
  }

  empty() {
    const start = this.state();
    const end = this.state();
    this.link(start, end);
    return { start, end };
  }

  // Fragments in sequence: each one's end epsilon-links to the next one's start.
  sequence(fragments) {
    if (fragments.length === 0) return this.empty();
    for (let i = 0; i + 1 < fragments.length; i += 1) {
      this.link(fragments[i].end, fragments[i + 1].start);
    }
    return { start: fragments[0].start, end: fragments[fragments.length - 1].end };
  }

  // Fragments as alternatives: a new start and end around all of them.
  alternatives(fragments) {
    const start = this.state();
    const end = this.state();
    for (const fragment of fragments) {
      this.link(start, fragment.start);
      this.link(fragment.end, end);
    }
    return { start, end };
  }
}

// The fragments on the stack above the nearest `(` or `|`, combined in sequence and
// pushed back as one fragment: one alternative of a group, or the whole pattern.
function collapseSequence(automaton, stack) {
  const fragments = [];
  while (stack.length > 0 && typeof stack[stack.length - 1] !== 'string') {
    fragments.unshift(stack.pop());
  }
  stack.push(automaton.sequence(fragments));
}

// A `)` closes a group: the stack holds `(`, then one fragment per alternative,
// separated by `|` markers. They combine into the group's fragment.
function closeGroup(automaton, stack) {
  collapseSequence(automaton, stack);
  const fragments = [stack.pop()];
  while (stack[stack.length - 1] === '|') {
    stack.pop();
    fragments.unshift(stack.pop());
  }
  stack.pop(); // the `(`
  stack.push(automaton.alternatives(fragments));
}

function compile(terms) {
  const automaton = new Automaton();
  const stack = [];
  for (const token of flatten(terms)) {
    if (token === '(') stack.push('(');
    else if (token === '|') {
      collapseSequence(automaton, stack);
      stack.push('|');
    } else if (token === ')') closeGroup(automaton, stack);
    else stack.push(automaton.leaf(token));
  }
  collapseSequence(automaton, stack);
  return { automaton, fragment: stack[0] };
}

// Every state reachable from `states` on epsilon edges alone, iteratively.
function closure(automaton, states) {
  const reached = new Set(states);
  const stack = [...states];
  while (stack.length > 0) {
    const state = stack.pop();
    for (const next of automaton.states[state].epsilon) {
      if (!reached.has(next)) {
        reached.add(next);
        stack.push(next);
      }
    }
  }
  return reached;
}

/** Whether the parsed `terms` match `value` whole, `separators` a Set of characters. */
export function matchPattern(terms, value, separators) {
  const { automaton, fragment } = compile(terms);
  let current = closure(automaton, [fragment.start]);
  for (const ch of value) {
    const next = [];
    for (const state of current) {
      for (const transition of automaton.states[state].transitions) {
        if (transitionMatches(transition, ch, separators)) next.push(transition.to);
      }
    }
    if (next.length === 0) return false;
    current = closure(automaton, next);
  }
  return current.has(fragment.end);
}
