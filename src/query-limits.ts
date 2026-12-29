import {
  ASTVisitor,
  GraphQLError,
  Kind,
  SelectionSetNode,
  ValidationContext,
  ValidationRule,
} from "graphql";

/**
 * Limits on one GraphQL operation (docs/books-app.md, section 8). They run as
 * validation rules in every mode. Fragment spreads and inline fragments are
 * followed. Each fragment is measured once, so a cyclic or exponential fragment
 * chain costs no more than a plain one. A spread counts each time it is used.
 */

export const MAX_QUERY_DEPTH = 10;
export const MAX_ALIASES = 15;
/**
 * Tokens (names, braces, values) in one query. Applied by the parser, before
 * validation: the standard rules compare every pair of fields with the same
 * name, so a 100 KB query of repeated fields would block the process for more
 * than a minute.
 */
export const MAX_QUERY_TOKENS = 1000;
/** Selections under these root fields are not counted for depth (GraphiQL introspection). */
const INTROSPECTION_ROOTS = new Set(["__schema", "__type"]);

interface Measure {
  /** Levels: a root field is 1. */
  depth: number;
  /** Fields with an alias, fragments included. */
  aliases: number;
}

const NONE: Measure = { depth: 0, aliases: 0 };

type FragmentMeasure = (name: string) => Measure;

const measureSet = (set: SelectionSetNode | undefined, fragment: FragmentMeasure): Measure => {
  let depth = 0;
  let aliases = 0;
  for (const selection of set?.selections ?? []) {
    let measured: Measure;
    if (selection.kind === Kind.FIELD) {
      const inner = selection.selectionSet ? measureSet(selection.selectionSet, fragment) : NONE;
      measured = {
        depth: INTROSPECTION_ROOTS.has(selection.name.value) ? 1 : 1 + inner.depth,
        aliases: (selection.alias ? 1 : 0) + inner.aliases,
      };
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      measured = measureSet(selection.selectionSet, fragment);
    } else {
      measured = fragment(selection.name.value);
    }
    depth = Math.max(depth, measured.depth);
    aliases += measured.aliases;
  }
  return { depth, aliases };
};

/**
 * A rule that measures each operation and reports the limits it exceeds.
 * Its memo lives for one validation run.
 */
const limitRule =
  (refuse: (measure: Measure) => string | undefined): ValidationRule =>
  (context: ValidationContext): ASTVisitor => {
    const memo = new Map<string, Measure>();
    const busy = new Set<string>();
    const fragment: FragmentMeasure = (name) => {
      const known = memo.get(name);
      if (known) {
        return known;
      }
      const definition = context.getFragment(name);
      // A cycle is reported by NoFragmentCycles; here it counts as nothing.
      if (!definition || busy.has(name)) {
        return NONE;
      }
      busy.add(name);
      const measured = measureSet(definition.selectionSet, fragment);
      busy.delete(name);
      memo.set(name, measured);
      return measured;
    };
    return {
      OperationDefinition(node) {
        const message = refuse(measureSet(node.selectionSet, fragment));
        if (message !== undefined) {
          context.reportError(new GraphQLError(message, { nodes: [node], extensions: { code: "BAD_USER_INPUT" } }));
        }
      },
    };
  };

export const depthRule: ValidationRule = limitRule(({ depth }) =>
  depth > MAX_QUERY_DEPTH ? `Query depth ${depth} exceeds the limit of ${MAX_QUERY_DEPTH} levels` : undefined,
);

export const aliasRule: ValidationRule = limitRule(({ aliases }) =>
  aliases > MAX_ALIASES ? `Query has ${aliases} aliases; the limit is ${MAX_ALIASES}` : undefined,
);
