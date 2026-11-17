import { copyFileSync, cpSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const require = createRequire(import.meta.url);

// Resolve from the installed, lockfile-pinned package and keep all viewer
// resources same-origin. The dashboard never sends opened PDFs to a CDN.
export function preparePdfViewerAssets(destination = join(root, "public", "pdfjs")) {
  const source = dirname(require.resolve("pdfjs-dist/package.json"));
  const { version } = JSON.parse(readFileSync(join(source, "package.json"), "utf8"));
  if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Invalid installed PDF.js version");
  const output = join(destination, version);
  mkdirSync(output, { recursive: true });
  copyFileSync(join(source, "build", "pdf.worker.min.mjs"), join(output, "pdf.worker.min.js"));
  copyFileSync(join(source, "LICENSE"), join(output, "LICENSE"));
  for (const folder of ["cmaps", "standard_fonts", "wasm", "iccs"]) {
    cpSync(join(source, folder), join(output, folder), { recursive: true });
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) preparePdfViewerAssets();
