// The document a general ref head builds (DESIGN.md "Rules and documents"): a trie of the
// paths its rules define, merged with the documents under it. A node of the trie is one of
//
//   {kind: 'object', children, whole}  a partial object: the keys defined under it, and the
//                                      whole object a complete rule gave it, when one did
//   {kind: 'set', elements, whole}     a partial set: the elements defined in it, and the
//                                      whole set a complete rule gave it, when one did
//   {kind: 'value', value}             a whole value: a rule's leaf, or a complete rule
//
// Two definitions of one path merge as OPA merges virtual documents: partial objects merge
// key by key, partial sets union, and a whole value stands only when everything defined
// under it is already in it, exactly (`p[q].r := {"s": 1}` beside `p.q.r.s := 1` agrees,
// beside `p.q.r.t := 1` it is the conflict). Anything else at one path, a set against an
// object, two different values, is OPA's `object keys must be unique` conflict.

import { CODES, regoError } from '../../core/errors.js';
import { equal, isObject, isSet, keyOf, objectOf, setOf } from '../../core/value.js';

const conflict = () => {
  throw regoError(CODES.evalConflict, 'object keys must be unique');
};

/** An empty partial-object node: the root of a ref rule set's document. */
export const objectNode = () => ({ kind: 'object', children: new Map(), whole: undefined });

/** A whole-value node holding `value`. */
export const valueNode = (value) => ({ kind: 'value', value });

/** A partial-set node holding the elements of `values`. */
export function setNode(values) {
  const node = { kind: 'set', elements: new Map(), whole: undefined };
  for (const value of values) {
    if (!node.elements.has(keyOf(value))) node.elements.set(keyOf(value), value);
  }
  return node;
}

/** A partial-object node whose keys hold the whole values of the object `value`. */
export function entriesNode(value) {
  const node = objectNode();
  for (const [key, child] of value.entries()) node.children.set(keyOf(key), [key, valueNode(child)]);
  return node;
}

function clone(node) {
  if (node.kind === 'value') return valueNode(node.value);
  if (node.kind === 'set') {
    const copy = setNode(node.elements.values());
    copy.whole = node.whole;
    return copy;
  }
  const copy = objectNode();
  copy.whole = node.whole;
  for (const [id, [key, child]] of node.children) copy.children.set(id, [key, clone(child)]);
  return copy;
}

// The node `node` becomes when a whole `value` is also defined at its path.
function withWhole(node, value) {
  if (node.kind === 'value') {
    if (!equal(node.value, value)) conflict();
    return node;
  }
  if (node.kind === 'set' && isSet(value)) {
    if (node.whole !== undefined && !equal(node.whole, value)) conflict();
    node.whole = value;
    return node;
  }
  if (node.kind === 'object' && isObject(value)) {
    if (node.whole !== undefined && !equal(node.whole, value)) conflict();
    node.whole = value;
    return node;
  }
  return conflict();
}

// The node at one path after `source` is merged into `node`; neither source nor a cached
// child trie is changed, a merged source is cloned where it stands alone.
function merge(node, source) {
  if (node === undefined) return clone(source);
  if (source.kind === 'value') return withWhole(node, source.value);
  if (node.kind === 'value') {
    const whole = node.value;
    if (source.kind === 'set' && isSet(whole)) {
      const partial = setNode(whole.values());
      partial.whole = whole;
      return merge(partial, source);
    }
    if (source.kind === 'object' && isObject(whole)) {
      const partial = objectNode();
      partial.whole = whole;
      return merge(partial, source);
    }
    return conflict();
  }
  if (node.kind !== source.kind) return conflict();
  if (node.kind === 'set') {
    for (const value of source.elements.values()) {
      if (!node.elements.has(keyOf(value))) node.elements.set(keyOf(value), value);
    }
    if (source.whole !== undefined) withWhole(node, source.whole);
    return node;
  }
  for (const [key, child] of source.children.values()) insert(node, [key], child);
  if (source.whole !== undefined) withWhole(node, source.whole);
  return node;
}

/** Merges the trie `source` into `node` at the path `path` of keys under it. */
export function insert(node, path, source) {
  let at = node;
  for (const key of path.slice(0, -1)) {
    const id = keyOf(key);
    const child = at.children.get(id)?.[1];
    const next = merge(child, objectNode());
    if (next.kind !== 'object') conflict();
    at.children.set(id, [at.children.get(id)?.[0] ?? key, next]);
    at = next;
  }
  const last = path[path.length - 1];
  const id = keyOf(last);
  const merged = merge(at.children.get(id)?.[1], source);
  at.children.set(id, [at.children.get(id)?.[0] ?? last, merged]);
}

// Whether everything the partial node defines is already in the whole `value`.
function within(node, value) {
  if (node.kind === 'value') return equal(node.value, value);
  if (node.kind === 'set') {
    return isSet(value) && [...node.elements.values()].every((element) => value.has(element));
  }
  return isObject(value) && [...node.children.values()].every(([key, child]) => {
    const held = value.get(key);
    return held !== undefined && within(child, held);
  });
}

/** The value of the trie `node`, its whole value when one was defined and the partial
 * definitions under it are already in it, else the conflict. */
export function materialize(node) {
  if (node.kind === 'value') return node.value;
  if (node.whole !== undefined) {
    if (!within(node, node.whole)) conflict();
    return node.whole;
  }
  if (node.kind === 'set') return setOf(node.elements.values());
  return objectOf([...node.children.values()].map(([key, child]) => [key, materialize(child)]));
}
