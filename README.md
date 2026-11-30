# Electron Runtime Check

Check that your compiled Electron app can resolve its runtime imports from the files you ship. The checker started in Trident after a dependency was available in development and missing from the packaged app.

## CLI

Requires Node.js 22.13 or later. Install as a development dependency.

```sh
npm install --save-dev electron-runtime-check
npx electron-runtime-check
```

Run the same check against an archive or an unpacked app directory containing its own `package.json`.

```sh
npx electron-runtime-check "release/mac-arm64/My App.app/Contents/Resources/app.asar"
```

By default the checker scans the directory containing the app's compiled `main` entry. Repeat `--scan` to specify other files or directories relative to the app root, for example when preload output lives separately.

```sh
npx electron-runtime-check path/to/app.asar --scan dist/main --scan dist/preload
```

## electron-builder hook

Add a hook file to your project.

```js
// scripts/check-packaged-app.mjs
export { default } from "electron-runtime-check/after-pack";
```

Point electron-builder at that file.

```yaml
afterPack: ./scripts/check-packaged-app.mjs
```

The hook checks `app.asar`, or the packaged `resources/app` directory with `asar: false`. A failure stops packaging. To select scan paths, wrap the hook.

```js
import afterPack from "electron-runtime-check/after-pack";

export default function checkPackagedApp(context) {
  afterPack(context, { scan: ["dist/main", "dist/preload"] });
}
```

## What it checks

- Literal `require()` and dynamic `import()` calls, static imports, and re-exports in compiled `.js`, `.cjs`, and `.mjs` files.
- Bare package imports against `dependencies` and `optionalDependencies` in the app manifest. An import that the app makes directly must be declared even when a transitive dependency happens to provide it.
- Module resolution from the importing file, with separate resolution rules for CommonJS and ESM. The resolved file must be inside the app. Node.js and Electron built-in modules are skipped.

The check scans application code without executing it. Computed specifiers, imports within installed dependencies, renderer-only code outside the scan paths, native binary compatibility, and runtime behavior still need separate coverage. Use a Node.js version close to the one bundled with your app for the closest match to its runtime.

## License

AGPL-3.0-only. Extracted from the [Trident runtime dependency checker](https://github.com/eastechs/trident/blob/a482193ce781cceee3b60e8de3fe5645a7c6d833/scripts/check-runtime-dependencies.js).
