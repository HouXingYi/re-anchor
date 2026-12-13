import { build } from "esbuild";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const directory = dirname(fileURLToPath(import.meta.url));
const result = await build({
  absWorkingDir: directory,
  entryPoints: ["mock-components.jsx"],
  outfile: "mock-components.bundle.js",
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  jsx: "automatic",
  minify: true,
  treeShaking: true,
  define: { "process.env.NODE_ENV": '"production"' },
  legalComments: "inline",
  banner: { js: "/* React and Ant Design prototype. See third-party-licenses.txt for license notices. */" },
  metafile: true,
});

const packages = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const parts = input.split(/[\\/]/);
  const moduleIndex = parts.lastIndexOf("node_modules");
  if (moduleIndex < 0) continue;
  const nameParts = parts[moduleIndex + 1].startsWith("@") ? 2 : 1;
  packages.add(parts.slice(0, moduleIndex + nameParts + 1).join("/"));
}

const notices = [];
for (const packagePath of Array.from(packages).sort()) {
  const root = join(directory, packagePath);
  const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  const files = (await readdir(root)).filter((name) => /^(license|licence|notice|copying)(\..+)?$/i.test(name));
  const terms = await Promise.all(files.sort().map((name) => readFile(join(root, name), "utf8")));
  notices.push(`${manifest.name} ${manifest.version} (${manifest.license || "see notices"})\n${terms.join("\n")}`);
}

await writeFile(join(directory, "third-party-licenses.txt"), [
  "Third-party notices for mock-components.bundle.js",
  ...notices,
].join("\n\n"));
