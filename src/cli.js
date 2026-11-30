#!/usr/bin/env node
import { parseArgs } from "node:util";
import { checkRuntimeDependencies, formatReport } from "./check.js";

const usage = `Usage: electron-runtime-check [app-directory | app.asar] [--scan <path>]...

Checks the compiled files beside the app's package.json main entry by default.
Repeat --scan to check specific files or directories relative to the app root.
With no app path, checks the current directory.`;

try {
  const { values, positionals } = parseArgs({
    options: {
      scan: { type: "string", multiple: true },
      help: { type: "boolean", short: "h" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    console.log(usage);
  } else {
    if (positionals.length > 1) throw new Error(usage);
    console.log(
      formatReport(
        checkRuntimeDependencies(positionals[0] ?? ".", { scan: values.scan }),
      ),
    );
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
