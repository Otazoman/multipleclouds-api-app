import { buildSchema, parse, validate } from "graphql";
import { aliasRule, depthRule, MAX_ALIASES, MAX_QUERY_DEPTH } from "../src/query-limits";

// A recursive schema, so that deep selections are valid GraphQL.
const schema = buildSchema(`
  type Query { node: Node, nodes: [Node] }
  type Node { name: String, child: Node }
`);

const errorsOf = (document: string, rule: typeof depthRule) =>
  validate(schema, parse(document), [rule]).map((error) => error.message);

/** A query with a chain of `depth` fields: node, child, ..., name. */
const chain = (depth: number): string => {
  const names = ["node", ...Array<string>(depth - 2).fill("child"), "name"];
  const open = names.slice(0, -1).map((name) => `${name} {`).join(" ");
  return `{ ${open} ${names[names.length - 1]} ${"}".repeat(depth - 1)} }`;
};

/** The same chain, split into one fragment per level (Node fragments). */
const fragmentChain = (depth: number): string => {
  const parts = [`{ node { ...F0 } }`];
  for (let i = 0; i < depth - 3; i++) {
    parts.push(`fragment F${i} on Node { child { ...F${i + 1} } }`);
  }
  parts.push(`fragment F${depth - 3} on Node { child { name } }`);
  return parts.join("\n");
};

/** An operation with `count` aliased fields at the root. */
const aliases = (count: number): string =>
  `{ ${Array.from({ length: count }, (_, i) => `a${i}: __typename`).join(" ")} }`;

describe("depth limit", () => {
  test(`${MAX_QUERY_DEPTH} levels are allowed, one more is refused`, () => {
    expect(errorsOf(chain(MAX_QUERY_DEPTH), depthRule)).toEqual([]);
    const errors = errorsOf(chain(MAX_QUERY_DEPTH + 1), depthRule);
    expect(errors).toEqual([`Query depth 11 exceeds the limit of 10 levels`]);
  });

  test("a root field is level 1", () => {
    expect(errorsOf("{ node { name } }", depthRule)).toEqual([]);
    expect(errorsOf("{ node }", depthRule)).toEqual([]);
  });

  test("fragments are followed", () => {
    expect(errorsOf(fragmentChain(MAX_QUERY_DEPTH), depthRule)).toEqual([]);
    expect(errorsOf(fragmentChain(MAX_QUERY_DEPTH + 1), depthRule)).toEqual([
      "Query depth 11 exceeds the limit of 10 levels",
    ]);
  });

  test("inline fragments do not add a level", () => {
    // The same chain, with an inline fragment at every level.
    const inline = (depth: number): string =>
      `{ node { ... on Node { ${"child { ... on Node { ".repeat(depth - 2)}name${" } }".repeat(depth - 2)} } } }`;
    expect(errorsOf(inline(MAX_QUERY_DEPTH), depthRule)).toEqual([]);
    expect(errorsOf(inline(MAX_QUERY_DEPTH + 1), depthRule)).toHaveLength(1);
  });

  test("selections under __schema and __type are not counted", () => {
    const introspection =
      "{ __schema { types { fields { type { ofType { ofType { ofType { ofType { ofType { ofType { ofType { ofType { ofType { ofType { name } } } } } } } } } } } } } } }";
    expect(errorsOf(introspection, depthRule)).toEqual([]);
    expect(errorsOf(`{ __type(name: "Node") { fields { type { ofType { ofType { name } } } } } }`, depthRule)).toEqual([]);
  });

  test("__typename at every level counts as a level", () => {
    const names = Array.from({ length: 11 }, () => "child { ").join("");
    expect(errorsOf(`{ node { ${names} __typename ${"}".repeat(12)} }`, depthRule)).toHaveLength(1);
  });
});

describe("alias limit", () => {
  test(`${MAX_ALIASES} aliases are allowed, one more is refused`, () => {
    expect(errorsOf(aliases(MAX_ALIASES), aliasRule)).toEqual([]);
    expect(errorsOf(aliases(MAX_ALIASES + 1), aliasRule)).toEqual([
      `Query has ${MAX_ALIASES + 1} aliases; the limit is ${MAX_ALIASES}`,
    ]);
  });

  test("aliases in fragments count each time the fragment is spread", () => {
    const once = `{ ...F } fragment F on Query { ${Array.from({ length: 10 }, (_, i) => `x${i}: __typename`).join(" ")} }`;
    expect(errorsOf(once, aliasRule)).toEqual([]);
    expect(errorsOf(`{ ...F ...G } fragment F on Query { ${Array.from({ length: 10 }, (_, i) => `x${i}: __typename`).join(" ")} } fragment G on Query { ${Array.from({ length: 6 }, (_, i) => `y${i}: __typename`).join(" ")} }`, aliasRule)).toHaveLength(1);
    expect(errorsOf(`{ ...F ...F } fragment F on Query { ${Array.from({ length: 8 }, (_, i) => `x${i}: __typename`).join(" ")} }`, aliasRule)).toHaveLength(1);
  });

  test("aliases in nested selections count", () => {
    expect(
      errorsOf(`{ node { ${Array.from({ length: 16 }, (_, i) => `a${i}: name`).join(" ")} } }`, aliasRule),
    ).toHaveLength(1);
  });
});

describe("fragments are measured once", () => {
  test("cyclic fragments answer quickly", () => {
    const cyclic = `{ node { ...A } } fragment A on Node { child { ...A } name }`;
    const started = Date.now();
    errorsOf(cyclic, depthRule);
    errorsOf(cyclic, aliasRule);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  test("an exponential fragment chain answers quickly and is refused by the alias limit", () => {
    // Each fragment spreads the next one twice: 2^30 uses of the last one.
    const parts = ["{ ...F0 }"];
    for (let i = 0; i < 30; i++) {
      parts.push(`fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`);
    }
    parts.push("fragment F30 on Query { a: __typename }");
    const started = Date.now();
    expect(errorsOf(parts.join("\n"), aliasRule)).toHaveLength(1);
    expect(errorsOf(parts.join("\n"), depthRule)).toEqual([]);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});
