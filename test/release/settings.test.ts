import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULT_CAPS, isInside, loadSettings, SettingsError } from "../../src/settings.ts";

function tempDir(prefix = "assetgrove-settings-test-"): string {
  return mkdtempSync(join(realpathSync(tmpdir()), prefix));
}

/** Writes `settings` to a fresh file outside any repository and returns its path. */
function settingsFile(settings: unknown, dir = tempDir()): string {
  const path = join(dir, "settings.json");
  writeFileSync(path, typeof settings === "string" ? settings : JSON.stringify(settings));
  return path;
}

function load(settings: unknown, options: { platform?: string } = {}) {
  return loadSettings({
    env: { ASSETGROVE_CONFIG: settingsFile(settings), HOME: tempDir() },
    cwd: tempDir(),
    ...options,
  });
}

const invalid = (pattern?: RegExp) => (error: unknown) => {
  assert.ok(error instanceof SettingsError, String(error));
  assert.equal(error.code, "settings_invalid");
  if (pattern) assert.match(error.message, pattern);
  return true;
};

const FORMAT = "assetgrove-settings/2";

function gitRepo(dir = tempDir()): string {
  execFileSync("git", ["init", "-q", dir]);
  return dir;
}

test("no file yields caps 5/10/5, no providers and attended mode", () => {
  const home = tempDir();
  const settings = loadSettings({
    env: { HOME: home, XDG_CONFIG_HOME: join(home, "config") },
    platform: "linux",
    cwd: home,
  });
  assert.equal(settings.exists, false);
  assert.equal(settings.path, join(home, "config", "assetgrove", "settings.json"));
  assert.deepEqual(settings.caps, { runUsd: 5, dailyUsd: 10, workItemUsd: 5 });
  assert.deepEqual(settings.caps, DEFAULT_CAPS);
  assert.deepEqual(settings.providers, {});
  assert.equal(settings.mode, "attended");
  assert.equal(settings.headless, undefined);
});

test("a minimal file gets the same defaults, and stateDir under the state home", () => {
  const home = tempDir();
  const settings = loadSettings({
    env: {
      ASSETGROVE_CONFIG: settingsFile({ format: FORMAT }),
      HOME: home,
      XDG_STATE_HOME: join(home, "state"),
    },
    platform: "linux",
    cwd: home,
  });
  assert.equal(settings.exists, true);
  assert.deepEqual(settings.caps, DEFAULT_CAPS);
  assert.equal(settings.mode, "attended");
  assert.equal(settings.stateDir, join(home, "state", "assetgrove"));
});

test("the full Phase 1 field set validates", () => {
  const stateDir = tempDir();
  const settings = load({
    format: FORMAT,
    stateDir,
    headless: { operator: "ci:example/repo" },
    caps: { runUsd: 2, dailyUsd: 8 },
    providers: {
      gateway: {
        adapter: "vercel-ai-gateway",
        keyEnv: "VERCEL_AI_GATEWAY_API_KEY",
        baseURL: "https://relay.example/v1",
        usdPerCredit: 0.01,
        limit: { kind: "key-budget", usd: 20, period: "monthly", acceptUnlimited: false },
      },
      local: { adapter: "local", baseURL: "http://127.0.0.1:8080/v1", free: true },
      limitOnly: { limit: { kind: "unlimited", acceptUnlimited: true } },
    },
    roles: {
      judge: {
        provider: "gateway",
        model: "m",
        outputGrant: { license: "LicenseRef-x", plan: "api", commercial: true, relabel: true },
        providerTerms: "t",
      },
    },
    routes: { "image.generate": { provider: "local", model: "m" } },
    extensions: ["@example/ext"],
    environment: { allow: [{ name: "HTTPS_PROXY", value: "http://proxy.example:3128" }] },
    reconcile: { marginUsd: 0.05, marginPct: 5 },
    spend: { acknowledgedHolds: ["ab12"] },
    keyGuard: { acknowledgedBlobs: ["cd34"] },
    commands: {
      approved: [
        { hash: "cd34", kind: "validator", argv: ["node", "v.js"], cwd: "tools", note: "n" },
      ],
    },
    promptPolicy: { allow: ["term"] },
    confirmedBy: { caps: { method: "elicitation", at: "2026-11-14T00:00:00Z", client: "c" } },
  });
  assert.equal(settings.mode, "headless");
  assert.equal(settings.headless?.operator, "ci:example/repo");
  assert.deepEqual(settings.caps, { runUsd: 2, dailyUsd: 8, workItemUsd: 5 });
  assert.equal(settings.stateDir, stateDir);
  assert.equal(settings.providers["gateway"]?.limit?.usd, 20);
  assert.deepEqual(settings.environment.allow, [
    { name: "HTTPS_PROXY", value: "http://proxy.example:3128" },
  ]);
  assert.deepEqual(settings.keyGuard.acknowledgedBlobs, ["cd34"]);
  assert.equal(settings.commands.approved[0]?.kind, "validator");
});

test("a settings file inside a temporary Git repository is refused", () => {
  const repo = gitRepo();
  const path = settingsFile({ format: FORMAT }, repo);
  // Inside the cwd's repository.
  assert.throws(
    () => loadSettings({ env: { ASSETGROVE_CONFIG: path }, cwd: repo }),
    invalid(/inside the project/),
  );
  // Inside --target's repository, and inside an input file's repository.
  const elsewhere = tempDir();
  assert.throws(
    () => loadSettings({ env: { ASSETGROVE_CONFIG: path }, cwd: elsewhere, target: repo }),
    invalid(/inside the project/),
  );
  mkdirSync(join(repo, "specs"));
  assert.throws(
    () =>
      loadSettings({
        env: { ASSETGROVE_CONFIG: path },
        cwd: elsewhere,
        inputs: [join(repo, "specs", "a.json")],
      }),
    invalid(/inside the project/),
  );
  // The same file outside every project in play is fine.
  assert.equal(loadSettings({ env: { ASSETGROVE_CONFIG: path }, cwd: elsewhere }).exists, true);
});

test("containment is case-insensitive when the platform parameter is win32 or darwin", () => {
  assert.equal(isInside("/a/Repo/settings.json", "/a/repo", "darwin"), true);
  assert.equal(isInside("C:\\Users\\Me\\Repo\\s.json", "c:\\users\\me\\repo", "win32"), true);
  assert.equal(isInside("/a/Repo/settings.json", "/a/repo", "linux"), false);
  assert.equal(isInside("/a/repository/s.json", "/a/repo", "darwin"), false);

  // Through loadSettings: a repository at <tmp>/Repo and the file at <tmp>/repo/settings.json.
  // On a case-sensitive file system these are two directories, and only win32/darwin treat them as one.
  const parent = tempDir();
  const repo = gitRepo(join(parent, "Repo"));
  mkdirSync(join(parent, "repo"), { recursive: true });
  const path = settingsFile({ format: FORMAT }, join(parent, "repo"));
  const options = { env: { ASSETGROVE_CONFIG: path }, cwd: repo };
  for (const platform of ["darwin", "win32"]) {
    assert.throws(() => loadSettings({ ...options, platform }), invalid(/inside the project/));
  }
  const caseSensitive = realpathSync(join(parent, "repo")) !== realpathSync(repo);
  if (caseSensitive && process.platform === "linux") {
    assert.equal(loadSettings({ ...options, platform: "linux" }).exists, true);
  }
});

test("a missing $ASSETGROVE_CONFIG target is refused", () => {
  const missing = join(tempDir(), "nope.json");
  assert.throws(
    () => loadSettings({ env: { ASSETGROVE_CONFIG: missing } }),
    invalid(/does not exist/),
  );
  assert.throws(
    () => loadSettings({ env: { ASSETGROVE_CONFIG: "relative.json" } }),
    invalid(/absolute/),
  );
});

test("an unknown field is refused, at the top level and nested", () => {
  assert.throws(() => load({ format: FORMAT, colour: "blue" }), invalid(/colour/));
  assert.throws(() => load({ format: FORMAT, caps: { hourlyUsd: 1 } }), invalid(/hourlyUsd/));
  assert.throws(
    () => load({ format: FORMAT, providers: { p: { adapter: "a", endpoint: "x" } } }),
    invalid(/endpoint/),
  );
});

test("an environment.allow entry that names a variable without its value is refused", () => {
  for (const allow of [["HTTPS_PROXY"], [{ name: "HTTPS_PROXY" }]])
    assert.throws(() => load({ format: FORMAT, environment: { allow } }), invalid(/allow/));
});

for (const field of ["apiKey", "key", "token", "secret", "APIKEY"]) {
  test(`a field named ${field} is refused anywhere in the file`, () => {
    assert.throws(
      () => load({ format: FORMAT, providers: { p: { adapter: "a", [field]: "sk-synthetic" } } }),
      invalid(new RegExp(`"${field}"`)),
    );
  });
}

test("a missing, unknown or newer format is refused", () => {
  assert.throws(() => load({}), invalid(/no format line/));
  assert.throws(() => load({ format: "assetgrove-recipe/1" }), invalid(/unknown format/));
  assert.throws(() => load({ format: "assetgrove-settings/3" }), invalid(/newer/));
  assert.throws(() => load("{not json"), invalid(/not valid JSON/));
});

test("a /1 settings file is refused as too_old, naming the /2 format line", () => {
  assert.throws(
    () => load({ format: "assetgrove-settings/1" }),
    (error: unknown) => {
      invalid(
        /earlier format this Assetgrove no longer reads; change its format line to "assetgrove-settings\/2"/,
      )(error);
      assert.equal(((error as Error).cause as { reason?: string }).reason, "too_old");
      return true;
    },
  );
});

test("free on a non-loopback host is refused", () => {
  assert.throws(
    () =>
      load({
        format: FORMAT,
        providers: { p: { adapter: "a", baseURL: "https://relay.example/v1", free: true } },
      }),
    invalid(/free/),
  );
  assert.throws(
    () => load({ format: FORMAT, providers: { p: { adapter: "a", free: true } } }),
    invalid(/free/),
  );
  for (const baseURL of ["http://localhost:1234", "http://127.0.0.1:1", "http://[::1]:8080/v1"]) {
    assert.equal(
      load({ format: FORMAT, providers: { p: { adapter: "a", baseURL, free: true } } }).exists,
      true,
    );
  }
});

test("an http non-loopback baseURL is refused", () => {
  assert.throws(
    () =>
      load({
        format: FORMAT,
        providers: { p: { adapter: "a", baseURL: "http://relay.example/v1" } },
      }),
    invalid(/https/),
  );
  assert.throws(
    () =>
      load({ format: FORMAT, providers: { p: { adapter: "a", baseURL: "ftp://relay.example/" } } }),
    invalid(/https/),
  );
});

test("a baseURL with a user name or password is refused without printing it", () => {
  for (const baseURL of [
    "https://u:sk-synthetic@relay.example/v1",
    "http://u:sk-synthetic@relay.example/v1",
    "https://sk-synthetic@relay.example/v1",
  ]) {
    assert.throws(
      () => load({ format: FORMAT, providers: { p: { adapter: "a", baseURL } } }),
      (error: unknown) => {
        assert.ok(error instanceof SettingsError);
        assert.equal(error.code, "settings_invalid");
        assert.match(error.message, /user name or password/);
        assert.doesNotMatch(error.message, /sk-synthetic/);
        return true;
      },
    );
  }
});

test("a role or route naming a provider not in providers is refused", () => {
  assert.throws(
    () => load({ format: FORMAT, roles: { judge: { provider: "ghost", model: "m" } } }),
    invalid(/ghost/),
  );
  assert.throws(
    () => load({ format: FORMAT, routes: { "image.generate": { provider: "ghost", model: "m" } } }),
    invalid(/ghost/),
  );
});

test("stateDir inside a project or relative is refused", () => {
  const repo = gitRepo();
  const path = settingsFile({ format: FORMAT, stateDir: join(repo, "state") });
  assert.throws(
    () => loadSettings({ env: { ASSETGROVE_CONFIG: path }, cwd: repo }),
    invalid(/stateDir/),
  );
  assert.throws(() => load({ format: FORMAT, stateDir: "state" }), invalid(/stateDir/));
});

test("a settings file in an outer repository is refused from a nested repository", () => {
  const outer = gitRepo();
  const inner = gitRepo(join(outer, "packages", "inner"));
  const path = settingsFile({ format: FORMAT }, outer);
  assert.throws(
    () => loadSettings({ env: { ASSETGROVE_CONFIG: path }, cwd: inner }),
    invalid(/inside the project/),
  );
});

test("a settings file in the main checkout is refused from a linked worktree", () => {
  const main = gitRepo();
  const git = (...args: string[]) =>
    execFileSync("git", [
      "-C",
      main,
      "-c",
      "user.name=t",
      "-c",
      "user.email=t@example.invalid",
      ...args,
    ]);
  git("-c", "commit.gpgsign=false", "commit", "-q", "--allow-empty", "-m", "start");
  const worktree = join(tempDir(), "linked");
  git("worktree", "add", "-q", "--detach", worktree);
  const path = settingsFile({ format: FORMAT }, main);
  assert.throws(
    () => loadSettings({ env: { ASSETGROVE_CONFIG: path }, cwd: worktree }),
    invalid(/inside the project/),
  );
  // The worktree is outside the main checkout, so only the .git file's pointer finds it.
  assert.equal(isInside(worktree, main), false);
});

test("an input file that is a symlink into a project is refused by the project it points into", () => {
  const repo = gitRepo();
  mkdirSync(join(repo, "specs"));
  writeFileSync(join(repo, "specs", "a.json"), "{}");
  const outside = tempDir();
  symlinkSync(join(repo, "specs", "a.json"), join(outside, "a.json"));
  const path = settingsFile({ format: FORMAT }, repo);
  assert.throws(
    () =>
      loadSettings({
        env: { ASSETGROVE_CONFIG: path },
        cwd: tempDir(),
        inputs: [join(outside, "a.json")],
      }),
    invalid(/inside the project/),
  );
});

test("a default stateDir or settings directory inside a project is refused", () => {
  const repo = gitRepo();
  const home = tempDir();
  // XDG_STATE_HOME inside the repository, with a settings file outside it.
  assert.throws(
    () =>
      loadSettings({
        env: {
          ASSETGROVE_CONFIG: settingsFile({ format: FORMAT }),
          HOME: home,
          XDG_STATE_HOME: join(repo, "state"),
        },
        platform: "linux",
        cwd: repo,
      }),
    invalid(/stateDir/),
  );
  // The same with no settings file at all.
  assert.throws(
    () =>
      loadSettings({
        env: { HOME: home, XDG_STATE_HOME: join(repo, "state") },
        platform: "linux",
        cwd: repo,
      }),
    invalid(/stateDir/),
  );
  // XDG_CONFIG_HOME inside the repository, where no settings file exists yet.
  assert.throws(
    () =>
      loadSettings({
        env: { HOME: home, XDG_CONFIG_HOME: join(repo, "config") },
        platform: "linux",
        cwd: repo,
      }),
    invalid(/settings directory/),
  );
  // An explicit stateDir outside the repository overrides the default one.
  const stateDir = tempDir();
  const settings = loadSettings({
    env: {
      ASSETGROVE_CONFIG: settingsFile({ format: FORMAT, stateDir }),
      HOME: home,
      XDG_STATE_HOME: join(repo, "state"),
    },
    platform: "linux",
    cwd: repo,
  });
  assert.equal(settings.stateDir, stateDir);
});

for (const field of ["api_key", "password", "accessToken"]) {
  test(`roles.*.outputGrant refuses an unknown field ${field}`, () => {
    assert.throws(
      () =>
        load({
          format: FORMAT,
          providers: { p: { adapter: "a" } },
          roles: { judge: { provider: "p", model: "m", outputGrant: { [field]: "sk-synthetic" } } },
        }),
      invalid(new RegExp(field)),
    );
  });
}

test("a baseURL with a query string is refused without printing it", () => {
  assert.throws(
    () =>
      load({
        format: FORMAT,
        providers: { p: { adapter: "a", baseURL: "https://relay.example/v1?key=sk-synthetic" } },
      }),
    (error: unknown) => {
      assert.ok(error instanceof SettingsError);
      assert.match(error.message, /query string/);
      assert.doesNotMatch(error.message, /sk-synthetic/);
      return true;
    },
  );
});

test("provider ids, role names and route operations named like a secret are accepted", () => {
  const settings = load({
    format: FORMAT,
    providers: { key: { adapter: "a" }, token: { adapter: "a" } },
    roles: { secret: { provider: "key", model: "m" } },
    routes: { token: { provider: "token", model: "m" } },
    confirmedBy: { apiKey: { method: "elicitation", at: "2026-11-14T00:00:00Z" } },
  });
  assert.deepEqual(Object.keys(settings.providers), ["key", "token"]);
  assert.equal(settings.roles["secret"]?.provider, "key");
  // A field inside an entry is still a field name.
  assert.throws(
    () => load({ format: FORMAT, providers: { key: { adapter: "a", token: "sk-synthetic" } } }),
    invalid(/"token" at providers\.key\.token/),
  );
});

test("unlimited needs acceptUnlimited", () => {
  assert.throws(
    () => load({ format: FORMAT, providers: { p: { limit: { kind: "unlimited" } } } }),
    invalid(/acceptUnlimited/),
  );
});

test("a repository at the home directory is not a project, so the default directories under it are accepted", () => {
  const home = gitRepo();
  const project = gitRepo(join(home, "work", "game"));
  const settings = loadSettings({ env: { HOME: home }, home, platform: "linux", cwd: project });
  assert.equal(settings.path, join(home, ".config", "assetgrove", "settings.json"));
  // A repository between the home directory and the cwd still counts.
  const outer = gitRepo(join(home, "outer"));
  const inner = gitRepo(join(outer, "vendor", "inner"));
  assert.throws(
    () =>
      loadSettings({
        env: { HOME: home, ASSETGROVE_CONFIG: settingsFile({ format: FORMAT }, outer) },
        home,
        platform: "linux",
        cwd: inner,
      }),
    invalid(),
  );
});

test("a route naming a provider id missing from settings exits 2 settings_invalid", () => {
  const settings = {
    format: FORMAT,
    stateDir: tempDir(),
    providers: { scripted: { limit: { kind: "prepaid", usd: 5 } } },
    routes: { still: { provider: "elsewhere", model: "m" } },
  };
  assert.throws(() => load(settings), invalid(/routes\.still names provider "elsewhere"/));
  // Through the CLI: a paid command reads the settings first and exits 2.
  let failure: { status: number; stdout: string } | undefined;
  try {
    execFileSync(process.execPath, ["src/cli.ts", "spend", "status", "--json"], {
      env: { ...process.env, ASSETGROVE_CONFIG: settingsFile(settings) },
      stdio: "pipe",
      encoding: "utf8",
    });
  } catch (error) {
    failure = error as { status: number; stdout: string };
  }
  assert.equal(failure?.status, 2);
  assert.equal(JSON.parse(failure.stdout).error.code, "settings_invalid");
});

test("a role or route outputGrant that is not a whole grant is settings_invalid", () => {
  const settings = {
    format: FORMAT,
    stateDir: tempDir(),
    providers: { scripted: {} },
    roles: { image: { provider: "scripted", model: "m", outputGrant: { license: "CC-BY-4.0" } } },
  };
  assert.throws(() => load(settings), invalid(/roles\.image\.outputGrant is not a grant/));
});

test("a /2 file without a search block leaves search absent", () => {
  const settings = load({ format: FORMAT });
  assert.equal(settings.search, undefined);
});

test("a /2 file with a full search block loads with defaults filled", () => {
  const folder = join(tempDir(), "concept-art");
  const full = load({
    format: FORMAT,
    search: {
      store: {
        uri: "s3://bucket/prefix",
        options: { endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto" },
        credentialsEnv: { accessKeyId: "AG_R2_KEY_ID", secretAccessKey: "AG_R2_SECRET" },
        writer: true,
      },
      embedder: "scripted",
      candidates: false,
      folders: [folder],
    },
  });
  assert.deepEqual(full.search, {
    store: {
      uri: "s3://bucket/prefix",
      options: { endpoint: "https://acct.r2.cloudflarestorage.com", region: "auto" },
      credentialsEnv: { accessKeyId: "AG_R2_KEY_ID", secretAccessKey: "AG_R2_SECRET" },
      embeds: "here",
      writer: true,
    },
    embedder: "scripted",
    model: "siglip2-base",
    candidates: false,
    nearMatch: true,
    folders: [folder],
  });
  assert.deepEqual(load({ format: FORMAT, search: {} }).search, {
    embedder: "local",
    model: "siglip2-base",
    candidates: true,
    nearMatch: true,
    folders: [],
  });
});

test("a GroveIndex server URL with a serverKey variable loads, embedding here by default", () => {
  const store = (extra: object = {}) =>
    load({
      format: FORMAT,
      search: {
        store: {
          uri: "https://idx.example.com/v1",
          credentialsEnv: { serverKey: "AG_IDX_KEY" },
          ...extra,
        },
      },
    }).search?.store;
  assert.deepEqual(store(), {
    uri: "https://idx.example.com/v1",
    options: {},
    credentialsEnv: { serverKey: "AG_IDX_KEY" },
    embeds: "here",
    writer: false,
  });
  assert.equal(store({ embeds: "server" })?.embeds, "server");
});

test("a server that embeds is refused under the hosted embedder, whose every embedding core confirms", () => {
  const settings = (embedder: "local" | "route") =>
    load({
      format: FORMAT,
      search: {
        embedder,
        store: {
          uri: "https://idx.example.com/v1",
          credentialsEnv: { serverKey: "AG_IDX_KEY" },
          embeds: "server",
        },
      },
    });
  assert.throws(() => settings("route"), invalid(/embeds "server" is for the local model/));
  assert.equal(settings("local").search?.store?.embeds, "server");
});

test("a server store refuses a key in the file, a credentialed or queried URL, plain http off loopback, options, and embeds on s3://", () => {
  const store = (uri: string, rest: object) =>
    load({
      format: FORMAT,
      search: { store: { uri, credentialsEnv: { serverKey: "K" }, ...rest } },
    });
  assert.throws(() => store("https://idx.example.com", { apiKey: "secret" }), invalid());
  assert.throws(
    () => store("https://u:p@idx.example.com", {}),
    invalid(/user name, password or query/),
  );
  assert.throws(
    () => store("https://idx.example.com/?k=1", {}),
    invalid(/user name, password or query/),
  );
  assert.throws(() => store("http://idx.example.com", {}), invalid(/https, or http on a loopback/));
  assert.equal(store("http://127.0.0.1:8080", {}).search?.store?.uri, "http://127.0.0.1:8080");
  assert.throws(
    () => store("https://idx.example.com", { options: { region: "auto" } }),
    invalid(/options/),
  );
  assert.throws(() => store("gs://b/p", {}), invalid());
  assert.throws(() => store("az://b/p", {}), invalid());
  assert.throws(
    () =>
      load({
        format: FORMAT,
        search: {
          store: {
            uri: "s3://b/p",
            credentialsEnv: { accessKeyId: "K", secretAccessKey: "S" },
            embeds: "server",
          },
        },
      }),
    invalid(/embeds/),
  );
});

test("a remote store must name the credential variables its scheme reads, and only those", () => {
  const store = (uri: string, credentialsEnv?: Record<string, string>) =>
    load({
      format: FORMAT,
      search: { store: { uri, ...(credentialsEnv && { credentialsEnv }) } },
    });
  assert.throws(() => store("s3://b/p"), invalid(/search\.store\.credentialsEnv/));
  assert.throws(() => store("https://idx.example.com"), invalid(/search\.store\.credentialsEnv/));
  assert.throws(
    () => store("s3://b/p", { accessKeyId: "K" }),
    invalid(/credentialsEnv for a s3:\/\/ store .*missing secretAccessKey/),
  );
  assert.throws(
    () => store("https://idx.example.com", { accessKeyId: "K", secretAccessKey: "S" }),
    invalid(/credentialsEnv for a https:\/\/ store names serverKey; missing serverKey/),
  );
  assert.throws(
    () => store("https://idx.example.com", { serverKey: "K", sessionToken: "T" }),
    invalid(/credentialsEnv for a https:\/\/ store .*sessionToken is not one/),
  );
  assert.deepEqual(
    store("https://idx.example.com", { serverKey: "K" }).search?.store?.credentialsEnv,
    { serverKey: "K" },
  );
  assert.deepEqual(
    store("s3://b/p", { accessKeyId: "K", secretAccessKey: "S", sessionToken: "T" }).search?.store
      ?.credentialsEnv,
    { accessKeyId: "K", secretAccessKey: "S", sessionToken: "T" },
  );
});

test("a store option other than endpoint and region is refused, naming the field", () => {
  for (const option of ["accessKey", "profile"]) {
    assert.throws(
      () =>
        load({
          format: FORMAT,
          search: {
            store: {
              uri: "s3://b/p",
              options: { [option]: "x" },
              credentialsEnv: { accessKeyId: "K", secretAccessKey: "S" },
            },
          },
        }),
      invalid(new RegExp(`search\\.store\\.options.*${option}`)),
    );
  }
});

test("a store uri that is not s3:// or a server URL is refused", () => {
  for (const uri of ["gs://b/p", "az://b/p", "file:///tmp/x", "s3://", "b/p"]) {
    assert.throws(
      () =>
        load({
          format: FORMAT,
          search: { store: { uri, credentialsEnv: { accessKeyId: "K", secretAccessKey: "S" } } },
        }),
      invalid(/search\.store\.uri/),
    );
  }
});

test("a store endpoint that is http, or carries userinfo or a query, is refused", () => {
  for (const endpoint of [
    "http://acct.example.com",
    "https://u:p@acct.example.com",
    "https://acct.example.com/?k=v",
  ]) {
    assert.throws(
      () =>
        load({
          format: FORMAT,
          search: {
            store: {
              uri: "s3://b/p",
              options: { endpoint },
              credentialsEnv: { accessKeyId: "K", secretAccessKey: "S" },
            },
          },
        }),
      invalid(/search\.store\.options\.endpoint/),
    );
  }
});
