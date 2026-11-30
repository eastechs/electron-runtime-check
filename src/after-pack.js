import fs from "node:fs";
import path from "node:path";
import { checkRuntimeDependencies, formatReport } from "./check.js";

/** @typedef {{ appOutDir: string, electronPlatformName: string, packager: { appInfo: { productFilename: string } } }} PackContext */

/**
 * electron-builder afterPack hook. Pass scan paths relative to the packaged app
 * to include, for example, a separate preload output directory.
 * @param {PackContext} context
 * @param {{scan?: string[]}} [options]
 */
export default function afterPack(context, options) {
  const { appOutDir, electronPlatformName, packager } = context;
  const resources =
    electronPlatformName === "darwin" || electronPlatformName === "mas"
      ? path.join(
          appOutDir,
          packager.appInfo.productFilename + ".app",
          "Contents",
          "Resources",
        )
      : path.join(appOutDir, "resources");
  const archive = path.join(resources, "app.asar");
  const target = fs.existsSync(archive) ? archive : path.join(resources, "app");
  console.log(formatReport(checkRuntimeDependencies(target, options)));
}
