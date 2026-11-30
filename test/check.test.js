import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { createPackageWithOptions } from "@electron/asar";
import afterPack from "../src/after-pack.js";
import { checkRuntimeDependencies } from "../src/check.js";

const cli = fileURLToPath(new URL("../src/cli.js", import.meta.url));

/** @param {import("node:test").TestContext} t */
function fixture(t) {
  const temp = fs.mkdtempSync(
    path.join(os.tmpdir(), "electron-runtime-fixture-"),
  );
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const app = path.join(temp, "app");
  fs.mkdirSync(app);

  /** @param {string} relative @param {string | object} contents */
  function write(relative, contents) {
    const file = path.join(app, relative);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      typeof contents === "string" ? contents : JSON.stringify(contents),
    );
    return file;
  }
  return { app, temp, write };
}

test("checks packages, local files, and Electron and Node built-ins", (t) => {
  const { app, write } = fixture(t);
  write("package.json", {
    main: "dist/main/boot.cjs",
    dependencies: { "@fixture/runtime": "1.0.0" },
    optionalDependencies: { "optional-runtime": "1.0.0" },
  });
  write("node_modules/@fixture/runtime/index.js", "");
  write("node_modules/optional-runtime/index.js", "");
  write(
    "dist/main/boot.cjs",
    [
      'require("node:fs");',
      'require("electron/main");',
      'require("@fixture/runtime");',
      'require("optional-runtime");',
      'require("./helper.cjs");',
    ].join("\n"),
  );
  write("dist/main/helper.cjs", "");
  write("dist/renderer/bundle.js", 'require("renderer-only");');
  assert.deepEqual(checkRuntimeDependencies(app), {
    moduleCount: 2,
    importCount: 3,
  });
});

test("reports undeclared, missing, and outside-app imports with file and line", (t) => {
  const { app, temp, write } = fixture(t);
  write("package.json", {
    devDependencies: { "dev-only": "1.0.0" },
    dependencies: { "missing-runtime": "1.0.0" },
  });
  write("node_modules/dev-only/index.js", "");
  fs.writeFileSync(path.join(temp, "external.cjs"), "");
  write(
    "index.js",
    [
      'require("dev-only");',
      'require("missing-runtime");',
      'require("../external.cjs");',
    ].join("\n"),
  );
  assert.throws(
    () => checkRuntimeDependencies(app),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(
        error.message,
        /index\.js:1: dev-only is not a declared production dependency/,
      );
      assert.match(
        error.message,
        /index\.js:2: cannot resolve missing-runtime/,
      );
      assert.match(
        error.message,
        /index\.js:3: \.\.\/external\.cjs resolves outside the app/,
      );
      return true;
    },
  );
});

test("uses the import and require conditions for both static and dynamic imports", (t) => {
  const { app, write } = fixture(t);
  write("package.json", {
    name: "fixture",
    main: "build/boot.mjs",
    dependencies: { conditional: "1.0.0" },
    imports: { "#internal": "./build/local.mjs" },
    exports: { "./local": "./build/local.mjs" },
  });
  write("node_modules/conditional/package.json", {
    exports: { import: "./import.mjs", require: "./require.cjs" },
  });
  write("node_modules/conditional/import.mjs", "");
  write("node_modules/conditional/require.cjs", "");
  write(
    "build/boot.mjs",
    [
      'import "conditional";',
      'export * from "#internal";',
      'export { local } from "fixture/local";',
      "import(`./local.mjs`);",
      "import(variable);",
    ].join("\n"),
  );
  write("build/helper.cjs", 'require("conditional");');
  write("build/local.mjs", "export const local = 1;");
  assert.deepEqual(checkRuntimeDependencies(app), {
    moduleCount: 3,
    importCount: 5,
  });

  fs.unlinkSync(path.join(app, "node_modules/conditional/import.mjs"));
  assert.throws(
    () => checkRuntimeDependencies(app),
    /boot\.mjs:1: cannot resolve conditional/,
  );
});

test("accepts explicit scan paths and rejects empty scans and paths outside the app", (t) => {
  const { app, temp, write } = fixture(t);
  write("package.json", { main: "main/app.js" });
  write("main/app.js", "");
  write("preload/extras.cjs", 'require("./missing.cjs");');
  write("empty/info.txt", "");
  assert.throws(
    () =>
      checkRuntimeDependencies(app, { scan: ["main", "preload/extras.cjs"] }),
    /extras\.cjs:1: cannot resolve/,
  );
  assert.throws(
    () => checkRuntimeDependencies(app, { scan: ["empty"] }),
    /No compiled JavaScript modules/,
  );
  assert.throws(
    () => checkRuntimeDependencies(app, { scan: [temp] }),
    /Scan path resolves outside the app/,
  );
  assert.deepEqual(
    checkRuntimeDependencies(app, { scan: ["main/app.js", "main"] }),
    { moduleCount: 1, importCount: 0 },
  );
});

test("runs the CLI against an ASAR, including an unpacked runtime module", async (t) => {
  const { app, temp, write } = fixture(t);
  const archive = path.join(temp, "app.asar");
  write("package.json", {});
  write("index.js", 'require("./unpacked.cjs");');
  write("unpacked.cjs", "");
  await createPackageWithOptions(app, archive, { unpack: "unpacked.cjs" });

  const success = spawnSync(process.execPath, [cli, archive], {
    encoding: "utf8",
  });
  assert.equal(success.status, 0, success.stderr);
  assert.match(
    success.stdout,
    /Verified 2 JavaScript files and 1 runtime import\./,
  );

  fs.unlinkSync(path.join(archive + ".unpacked", "unpacked.cjs"));
  const failure = spawnSync(process.execPath, [cli, archive], {
    encoding: "utf8",
  });
  assert.equal(failure.status, 1);
  assert.match(failure.stderr, /unpacked\.cjs/);
});

test("the hook checks the packaged directory and propagates missing imports", (t) => {
  const { app, temp, write } = fixture(t);
  for (const platform of ["darwin", "mas", "win32", "linux"]) {
    write("package.json", {});
    write("index.js", 'require("./missing.cjs");');
    const appOutDir = path.join(temp, platform);
    const resources =
      platform === "darwin" || platform === "mas"
        ? path.join(appOutDir, "Fixture.app", "Contents", "Resources")
        : path.join(appOutDir, "resources");
    fs.mkdirSync(resources, { recursive: true });
    fs.cpSync(app, path.join(resources, "app"), { recursive: true });
    assert.throws(
      () =>
        afterPack({
          appOutDir,
          electronPlatformName: platform,
          packager: { appInfo: { productFilename: "Fixture" } },
        }),
      /index\.js:1: cannot resolve \.\/missing\.cjs/,
    );
  }
});
