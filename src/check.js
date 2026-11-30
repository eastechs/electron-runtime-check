import fs from "node:fs";
import { createRequire, isBuiltin } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { extractAll, uncache } from "@electron/asar";
import { resolve as resolveImport } from "import-meta-resolve";
import ts from "typescript";

/** @typedef {{ scan?: string[] }} CheckOptions */
/** @typedef {{ name?: string, main?: string, dependencies?: Record<string, string>, optionalDependencies?: Record<string, string> }} Manifest */

const electronModules = new Set([
  "electron",
  "electron/main",
  "electron/renderer",
  "electron/common",
]);

/** @param {string} root @param {string} file */
function isInside(root, file) {
  const relative = path.relative(root, file);
  return (
    relative !== ".." &&
    !relative.startsWith(".." + path.sep) &&
    !path.isAbsolute(relative)
  );
}

/** @param {string} specifier */
function dependencyName(specifier) {
  if (
    specifier.startsWith(".") ||
    specifier.startsWith("#") ||
    specifier.startsWith("file:") ||
    path.isAbsolute(specifier)
  ) {
    return undefined;
  }
  return specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");
}

/** @param {ts.Node} node */
function runtimeImport(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
    return { specifier: node.moduleSpecifier, esm: true };
  }
  if (ts.isCallExpression(node)) {
    const { expression } = node;
    if (expression.kind === ts.SyntaxKind.ImportKeyword) {
      return { specifier: node.arguments[0], esm: true };
    }
    if (ts.isIdentifier(expression) && expression.text === "require") {
      return { specifier: node.arguments[0], esm: false };
    }
  }
}

/**
 * Check literal imports in a built Electron app directory or app.asar.
 * @param {string} target
 * @param {CheckOptions} [options]
 */
export function checkRuntimeDependencies(target, options = {}) {
  if (!target.endsWith(".asar")) return checkDirectory(target, options);

  const directory = fs.mkdtempSync(
    path.join(os.tmpdir(), "electron-runtime-check-"),
  );
  const archive = path.resolve(target);
  try {
    uncache(archive);
    extractAll(archive, directory);
    return checkDirectory(directory, options);
  } finally {
    uncache(archive);
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

/** @param {string} directory @param {CheckOptions} options */
function checkDirectory(directory, { scan = [] }) {
  const root = fs.realpathSync(directory);
  /** @type {Manifest} */
  const manifest = JSON.parse(
    fs.readFileSync(path.join(root, "package.json"), "utf8"),
  );
  const requireFromApp = createRequire(path.join(root, "package.json"));
  const declared = new Set([
    ...Object.keys(manifest.dependencies ?? {}),
    ...Object.keys(manifest.optionalDependencies ?? {}),
  ]);
  /** @type {string[]} */
  const failures = [];
  /** @type {Set<string>} */
  const visited = new Set();
  let moduleCount = 0;
  let importCount = 0;

  /** @param {string} file */
  function checkFile(file) {
    moduleCount++;
    const source = ts.createSourceFile(
      file,
      fs.readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest,
      false,
      ts.ScriptKind.JS,
    );
    const resolveRequire = createRequire(file).resolve;
    const parentUrl = pathToFileURL(file).href;

    /** @param {ts.Node} node */
    function visit(node) {
      const imported = runtimeImport(node);
      const literal = imported?.specifier;
      if (imported && literal && ts.isStringLiteralLike(literal)) {
        const specifier = literal.text;
        if (!isBuiltin(specifier) && !electronModules.has(specifier)) {
          importCount++;
          const line =
            source.getLineAndCharacterOfPosition(literal.getStart(source))
              .line + 1;
          const location = path.relative(root, file) + ":" + line;
          const dependency = dependencyName(specifier);
          if (
            dependency &&
            dependency !== manifest.name &&
            !declared.has(dependency)
          ) {
            failures.push(
              location +
                ": " +
                dependency +
                " is not a declared production dependency",
            );
          }

          try {
            const resolved = imported.esm
              ? resolveImport(specifier, parentUrl)
              : resolveRequire(specifier);
            if (!isBuiltin(resolved) && !electronModules.has(resolved)) {
              const resolvedFile = fs.realpathSync(
                imported.esm ? fileURLToPath(resolved) : resolved,
              );
              if (!fs.statSync(resolvedFile).isFile()) {
                failures.push(
                  location + ": " + specifier + " does not resolve to a file",
                );
              } else if (!isInside(root, resolvedFile)) {
                failures.push(
                  location + ": " + specifier + " resolves outside the app",
                );
              }
            }
          } catch {
            failures.push(
              location + ": cannot resolve " + specifier + " from the app",
            );
          }
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }

  /** @param {string} target */
  function walk(target) {
    const file = fs.realpathSync(target);
    if (!isInside(root, file))
      throw new Error("Scan path resolves outside the app: " + target);
    if (visited.has(file)) return;
    visited.add(file);
    const stat = fs.statSync(file);
    if (stat.isDirectory()) {
      for (const entry of fs.readdirSync(file, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.isSymbolicLink()) continue;
        walk(path.join(file, entry.name));
      }
    } else if (stat.isFile() && /\.[cm]?js$/.test(file)) {
      checkFile(file);
    }
  }

  if (scan.length === 0) {
    const entry = fs.realpathSync(
      requireFromApp.resolve(path.resolve(root, manifest.main ?? "index.js")),
    );
    if (!isInside(root, entry))
      throw new Error("App entry resolves outside the app: " + entry);
    scan = [path.dirname(entry)];
  }
  for (const target of scan) walk(path.resolve(root, target));

  if (moduleCount === 0)
    throw new Error("No compiled JavaScript modules found in the scan paths.");
  if (failures.length)
    throw new Error("Runtime dependency check failed:\n" + failures.join("\n"));
  return { moduleCount, importCount };
}

/** @param {{moduleCount: number, importCount: number}} report */
export function formatReport({ moduleCount, importCount }) {
  const files = moduleCount === 1 ? "file" : "files";
  const imports = importCount === 1 ? "import" : "imports";
  return `Verified ${moduleCount} JavaScript ${files} and ${importCount} runtime ${imports}.`;
}
