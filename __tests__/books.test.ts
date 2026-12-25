import { graphql } from "graphql";
import { Entity, EntityRepository, ListQuery, Values } from "../src/data/repository";
import { Loaders } from "../src/data/loaders";
import { QueryRunner } from "../src/data/queries";
import { EntityService, EntityWriter } from "../src/data/service";
import { loadModels } from "../src/models/load";
import { buildSchema, GraphQLContext } from "../src/schema";

// The real models directory, so the books rules run on models/book.yaml.
const models = loadModels();
const bookModel = models.find((m) => m.name === "Book");
if (!bookModel) throw new Error("models/book.yaml is missing");

const ID = "6f1c2b4e-8a9d-4c3b-9e7f-1a2b3c4d5e6f";

const entity = (extra: Partial<Entity> = {}): Entity => ({
  id: ID,
  title: "Example Book",
  borrowerName: null,
  dueOn: null,
  ownerCloud: "aws",
  version: 1,
  createdAt: new Date(0),
  updatedAt: new Date(0),
  ...extra,
});

/** In-memory repository that records the calls, in the style of data.test.ts. */
const fakeRepository = (rows: Entity[] = []) => {
  const calls: { method: string; args: unknown[] }[] = [];
  const store = new Map(rows.map((r) => [r.id, r]));
  const repository: EntityRepository = {
    findById: async (id) => store.get(id) ?? null,
    findByIds: async (ids) => ids.flatMap((id) => store.get(id) ?? []),
    list: async (q: ListQuery) => {
      calls.push({ method: "list", args: [q] });
      return [...store.values()];
    },
    listByParents: async () => [],
    insert: async (values: Values, ownerCloud) => {
      calls.push({ method: "insert", args: [values, ownerCloud] });
      return entity({ ...values, ownerCloud });
    },
    update: async (id, version, changes) => {
      calls.push({ method: "update", args: [id, version, changes] });
      const row = store.get(id);
      return row && row.version === version ? { ...row, ...changes, version: version + 1 } : null;
    },
    delete: async (id, version) => {
      calls.push({ method: "delete", args: [id, version] });
      return store.get(id)?.version === version;
    },
    updateWhere: async () => 0,
    deleteWhere: async () => 0,
  };
  return { repository, calls };
};

/** The real service and schema, over the in-memory repository. */
const setup = (rows: Entity[] = []) => {
  const { repository, calls } = fakeRepository(rows);
  const write: EntityWriter = (_meta, fn) => fn(repository);
  const service = new EntityService(bookModel, repository, write, "google");
  const services = new Map([["Book", service]]);
  const context: GraphQLContext = {
    services,
    queries: {} as QueryRunner,
    loaders: new Loaders(services),
    cloudId: "google",
  };
  const run = (source: string) =>
    graphql({ schema: buildSchema(models), source, contextValue: context });
  return { run, calls };
};

const errorCode = (result: { errors?: readonly { extensions?: Record<string, unknown> }[] }) =>
  result.errors?.[0]?.extensions?.code;

describe("books model", () => {
  test("is loaded from models/book.yaml with the planned table and limits", () => {
    expect(bookModel).toMatchObject({ name: "Book", table: "books" });
    expect(bookModel?.list.maxLimit).toBe(100);
  });

  test("blank title is refused", async () => {
    const { run, calls } = setup();
    const result = await run(`mutation { createBook(input: {title: "   "}) { id } }`);
    expect(errorCode(result)).toBe("BAD_USER_INPUT");
    expect(calls).toEqual([]);
  });

  test("title over 200 characters is refused", async () => {
    const { run, calls } = setup();
    const title = "a".repeat(201);
    const result = await run(`mutation { createBook(input: {title: "${title}"}) { id } }`);
    expect(errorCode(result)).toBe("BAD_USER_INPUT");
    expect(calls).toEqual([]);
  });

  test("invalid dueOn is refused", async () => {
    const { run, calls } = setup([entity()]);
    const result = await run(
      `mutation { updateBook(id: "${ID}", version: 1, input: {dueOn: "2027-02-30"}) { id } }`,
    );
    expect(errorCode(result)).toBe("BAD_USER_INPUT");
    expect(calls).toEqual([]);
  });

  test("lend sets borrowerName and dueOn together", async () => {
    const { run, calls } = setup([entity()]);
    const result = await run(
      `mutation { updateBook(id: "${ID}", version: 1, input: {borrowerName: "Example Borrower", dueOn: "2027-01-15"}) { borrowerName dueOn version } }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      updateBook: { borrowerName: "Example Borrower", dueOn: "2027-01-15", version: 2 },
    });
    expect(calls[0]).toEqual({
      method: "update",
      args: [ID, 1, { borrowerName: "Example Borrower", dueOn: "2027-01-15" }],
    });
  });

  test("return clears borrowerName and dueOn with null", async () => {
    const { run, calls } = setup([
      entity({ version: 2, borrowerName: "Example Borrower", dueOn: "2027-01-15" }),
    ]);
    const result = await run(
      `mutation { updateBook(id: "${ID}", version: 2, input: {borrowerName: null, dueOn: null}) { borrowerName dueOn version } }`,
    );
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ updateBook: { borrowerName: null, dueOn: null, version: 3 } });
    expect(calls[0]).toEqual({ method: "update", args: [ID, 2, { borrowerName: null, dueOn: null }] });
  });

  test("stale version gives VERSION_CONFLICT with the current version", async () => {
    const { run } = setup([entity({ version: 2, borrowerName: "Example Borrower" })]);
    const result = await run(
      `mutation { updateBook(id: "${ID}", version: 1, input: {borrowerName: "Other"}) { id } }`,
    );
    expect(errorCode(result)).toBe("VERSION_CONFLICT");
    expect(result.errors?.[0]?.extensions?.currentVersion).toBe(2);
  });

  test("filter borrowerName isNull is accepted and passed to the repository", async () => {
    const { run, calls } = setup();
    const result = await run(`{ books(where: {borrowerName: {isNull: true}}) { id title } }`);
    expect(result.errors).toBeUndefined();
    expect(calls[0].args[0]).toMatchObject({
      where: { borrowerName: { isNull: true } },
      limit: 20,
      offset: 0,
    });
  });
});
