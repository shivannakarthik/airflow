// Copies the three browser libraries the reading page loads from node_modules into public/vendor,
// so they are served from the app itself and pinned by package-lock.json instead of being committed.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

const files = [
  ["node_modules/marked/lib/marked.umd.js", "public/vendor/marked/marked.umd.js"],
  ["node_modules/@highlightjs/cdn-assets/highlight.min.js", "public/vendor/highlightjs/highlight.min.js"],
  ["node_modules/mermaid/dist/mermaid.min.js", "public/vendor/mermaid/mermaid.min.js"],
];

for (const [from, to] of files) {
  // Source maps are not published, so drop the pointer to one rather than ship a dead link.
  const source = (await readFile(from, "utf8")).replace(/^\/\/# sourceMappingURL=.*$/m, "");
  await mkdir(dirname(to), { recursive: true });
  await writeFile(to, source);
}
console.log(`copy-vendor: copied ${files.length} files to public/vendor`);
