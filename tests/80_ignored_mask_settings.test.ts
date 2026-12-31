import { TslogConfigError } from "../src/core/config.js";
import { Logger } from "../src/index.js";

// A mask setting that has no effect prints secrets in plain text, so tslog reports it in production too.
// Each setting is reported once per process: the tests below use a different setting each.

const saved = { NODE_ENV: process.env.NODE_ENV, TSLOG_DISABLE_WARNINGS: process.env.TSLOG_DISABLE_WARNINGS };

function setEnv(name: keyof typeof saved, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

/** The console.warn messages printed while constructing loggers. */
function warningsOf(run: () => void): string[] {
  const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    run();
    return spy.mock.calls.map(([message]) => String(message));
  } finally {
    spy.mockRestore();
  }
}

const create = (settings: unknown) => new Logger(settings as never);

describe("mask settings that have no effect", () => {
  beforeEach(() => {
    setEnv("NODE_ENV", "production");
    setEnv("TSLOG_DISABLE_WARNINGS", undefined);
  });
  afterEach(() => {
    setEnv("NODE_ENV", saved.NODE_ENV);
    setEnv("TSLOG_DISABLE_WARNINGS", saved.TSLOG_DISABLE_WARNINGS);
  });

  test.each([
    ["a v4 key", { maskValuesRegEx: [/x/] }, '"maskValuesRegEx" was removed in v5'],
    ["an unknown masking key", { maskFields: ["password"] }, 'unknown setting "maskFields"'],
    ["another library's name for it", { redact: ["password"] }, 'unknown setting "redact"'],
    ["a misspelled group", { maks: { keys: ["password"] } }, 'unknown setting "maks" — did you mean "mask"?'],
    ["an unknown key inside mask", { mask: { key: ["password"] } }, 'unknown setting "mask.key" — did you mean "mask.keys"?'],
    ["a flag instead of the group", { mask: true }, "mask must be an object"],
    ["a string instead of a list of keys", { mask: { keys: "password" } }, "mask.keys must be an array"],
    ["a string instead of a list of paths", { mask: { paths: "user.password" } }, "mask.paths must be an array"],
  ])("%s is reported once in production, with a working replacement", (_name, settings, expected) => {
    const warnings = warningsOf(() => {
      create({ type: "hidden", ...settings });
      create({ type: "hidden", ...settings });
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toContain(expected);
    expect(warnings[0]).toContain('masks nothing. Example: mask: { keys: ["password"] }');
  });

  test("a sub-logger's own setting is reported, and creating further children stays quiet", () => {
    const parent = create({ type: "hidden", mask: { keys: ["password"] } });
    const warnings = warningsOf(() => {
      for (let i = 0; i < 3; i++) {
        parent.getSubLogger({ mask: { maskKeys: ["token"] } } as never).getSubLogger({ name: "grandchild" });
      }
    });
    expect(warnings).toEqual([expect.stringContaining('unknown setting "mask.maskKeys"')]);
  });

  test.each([
    ["a complete mask group", { mask: { keys: ["a"], paths: ["a.b"], regex: [/x/], caseInsensitive: true, placeholder: "-", censor: "hash", hashLabel: "h" } }],
    ["an empty mask group", { mask: { keys: [] } }],
    ["masking switched off", { mask: false }],
    ["a missing mask group", { mask: undefined }],
    ["other mistakes, which stay development-only", { minLvl: 3, pretty: { tempalte: "x" }, minLevel: "NOPE", json: { time: "nope" } }],
    ["fields passed as settings that merely resemble mask", { task: "import", mark: 1, requestId: "r" }],
  ])("%s prints nothing in production", (_name, settings) => {
    expect(warningsOf(() => create({ type: "hidden", ...settings }))).toEqual([]);
  });

  test("TSLOG_DISABLE_WARNINGS silences the report", () => {
    setEnv("TSLOG_DISABLE_WARNINGS", "1");
    expect(warningsOf(() => create({ type: "hidden", censorFields: ["password"] }))).toEqual([]);
  });

  test("strictConfig throws for a mask group of the wrong type", () => {
    for (const mask of [["password"], "password", true, { keys: "password" }]) {
      expect(() => create({ type: "hidden", strictConfig: true, mask })).toThrow(TslogConfigError);
    }
    expect(() => create({ type: "hidden", strictConfig: true, mask: { keys: ["password"] } })).not.toThrow();
  });

  test("the report never contains the configured values and survives a getter that throws", () => {
    const hostile = Object.defineProperty({ type: "hidden" }, "mas", {
      enumerable: true,
      get() {
        throw new Error("nope");
      },
    });
    const warnings = warningsOf(() => {
      expect(() => create(hostile)).not.toThrow();
      create({ type: "hidden", maskSecrets: ["s3cr3t-value"] });
    });
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).not.toContain("s3cr3t-value");
  });

  test("development reports the same text", () => {
    setEnv("NODE_ENV", "development");
    const warnings = warningsOf(() => create({ type: "hidden", maskValuesOfKeys: ["password"] }));
    expect(warnings).toEqual([expect.stringMatching(/"maskValuesOfKeys" was removed in v5 — use mask\.keys .*masks nothing/)]);
  });
});
