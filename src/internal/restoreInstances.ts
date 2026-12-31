import { isRealError } from "./errorUtils.js";

/** An object, the masked copy made of it, and where that copy is used. */
interface Pair {
  source: object;
  copy: object;
  /** The property under which it was found first. */
  key: string;
  holders: Pair[];
  children: Pair[];
  places: [holder: Pair, key: string][];
  /** Whether the `toJSON` of the source returned something or threw; not set without one. */
  toJSONWorks?: boolean;
  /** The holders that print it for certain: their `toJSON` returned it, or it is an entry of a Map or Set. */
  printedBy: Set<Pair>;
}

const isObject = (value: unknown): value is object => typeof value === "object" && value !== null;

/** What a copy can stand in for completely: objects, arrays, dates and errors. */
function isOrdinary(value: object): boolean {
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || [Object.prototype, Array.prototype, Date.prototype].includes(prototype) || isRealError(value);
}

/** Masking turns a subclass of these into the plain type. */
function isSameKind(a: object, b: object): boolean {
  return Object.getPrototypeOf(a) === Object.getPrototypeOf(b) || [Array, Date, Map, Set].some((type) => a instanceof type && b instanceof type);
}

const hasToJSON = (value: object): boolean => typeof (value as { toJSON?: unknown }).toJSON === "function";

/**
 * Masking copies every object. The copy of a request, a RegExp or a class with #private fields does not work, because
 * it lacks what the methods need. Put the originals back into `copy`, the masked form of `source`, if the mask changed
 * nothing in them, in anything they refer to, or in what their `toJSON` returns.
 *
 * Every object is compared once. A copy that stays keeps its content: its methods could read an original inside it.
 *
 * @param replaced - what a censor function returned: always a change, and not ours to read or write.
 */
export function restoreInstances(source: object, copy: object, replaced?: ReadonlySet<unknown>): void {
  // Keyed by copy and visited in insertion order, including the pairs added on the way.
  const pairs = new Map<object, Pair>([[copy, { source, copy, key: "", holders: [], children: [], places: [], printedBy: new Set() }]]);
  const changed = new Set<Pair>();

  const compare = (holder: Pair, original: unknown, masked: unknown, key?: string): void => {
    if (Object.is(original, masked)) {
      return;
    }
    if (!isObject(original) || !isObject(masked) || replaced?.has(masked) || !isSameKind(original, masked)) {
      changed.add(holder);
      return;
    }
    let pair = pairs.get(masked);
    if (pair === undefined) {
      pair = { source: original, copy: masked, key: key ?? "", holders: [], children: [], places: [], printedBy: new Set() };
      pairs.set(masked, pair);
    } else if (pair.source !== original) {
      changed.add(holder);
    }
    pair.holders.push(holder);
    if (key === undefined) {
      pair.printedBy.add(holder);
    }
    holder.children.push(pair);
    if (key !== undefined && !isOrdinary(original)) {
      pair.places.push([holder, key]);
    }
  };

  // Their own `toJSON` throws. They stay copies, and so does what holds them, up to an object whose `toJSON` works
  // without them.
  const broken = new Set<Pair>();
  const staying = new Set<Pair>();
  for (const pair of pairs.values()) {
    try {
      compareContent(pair, compare);
      if (pair.toJSONWorks === false) {
        broken.add(pair);
      }
      if (isOrdinary(pair.source) && hasToJSON(pair.source)) {
        staying.add(pair);
      }
    } catch {
      // It cannot be read completely, so the copy stays.
      changed.add(pair);
    }
  }
  // A Set visits entries added while iterating, so these two walk all the way up and all the way down.
  for (const pair of changed) {
    for (const holder of pair.holders) {
      changed.add(holder);
    }
    if (!isOrdinary(pair.source)) {
      staying.add(pair);
    }
  }
  for (const pair of staying) {
    for (const child of pair.children) {
      staying.add(child);
    }
  }
  for (const pair of broken) {
    for (const holder of pair.holders) {
      if (holder.toJSONWorks !== true || pair.printedBy.has(holder)) {
        broken.add(holder);
      }
    }
  }
  for (const pair of pairs.values()) {
    for (const [holder, key] of changed.has(pair) || broken.has(pair) ? [] : pair.places) {
      if (!staying.has(holder)) {
        (holder.copy as Record<string, unknown>)[key] = pair.source;
      }
    }
  }
}

function compareContent(pair: Pair, compare: (holder: Pair, original: unknown, masked: unknown, key?: string) => void): void {
  const source = pair.source as Record<string, unknown>;
  const copy = pair.copy as Record<string, unknown>;
  if (source instanceof Date) {
    compare(pair, source.getTime(), (copy as unknown as Date).getTime());
  } else if (hasToJSON(source)) {
    // The copy returns the masked result stored by the masking pass, so this ends.
    let json: unknown;
    try {
      json = (source as { toJSON: (key: string) => unknown }).toJSON(pair.key);
      pair.toJSONWorks = true;
    } catch {
      pair.toJSONWorks = false;
    }
    if (pair.toJSONWorks) {
      compare(pair, json, (copy as { toJSON: (key: string) => unknown }).toJSON(pair.key));
    }
  }
  if (source instanceof Map || source instanceof Set) {
    const entries = [...(copy as unknown as Iterable<unknown>)];
    compare(pair, source.size, entries.length);
    [...source].forEach((entry, index) => {
      compare(pair, entry, entries[index]);
    });
  }
  for (const key of Object.getOwnPropertyNames(source)) {
    if (key !== "toJSON") {
      compare(pair, source[key], copy[key], key);
    }
  }
}
