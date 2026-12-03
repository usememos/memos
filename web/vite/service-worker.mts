import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { Plugin } from "vite";

interface Options {
  /** The worker's source, relative to the project root. */
  entry: string;
  /** The public directory, whose files are served beside the app at the root. */
  publicDir: string;
  /** Language codes. Each language is its own file, and only the one in use is worth keeping. */
  locales: string[];
}

const MANIFEST_PLACEHOLDER = "__MEMOS_SW_MANIFEST__";

/**
 * Large files that only some memos or pages need: maps and math. They are left out of the
 * precache and stored the first time they are used, like the languages.
 */
const ON_DEMAND_CHUNKS = ["positron", "maplibre-gl-worker", "BasemapLayer", "leaflet-vendor", "katex"];

/** `name-hash.ext` to `name`. */
const chunkName = (file: string) => basename(file).replace(/-[\w-]{8}\.\w+$/, "");

/**
 * Emits the service worker as `/sw.js` and writes into it the files a browser needs to
 * start the app with no network. No service worker library is involved: every built file
 * already has its content hash in its name, so the list alone identifies a version.
 */
export function serviceWorker({ entry, publicDir, locales }: Options): Plugin {
  const onDemand = new Set([...ON_DEMAND_CHUNKS, ...locales.filter((locale) => locale !== "en")]);
  // Only scripts, styles and the modern font format: a browser that runs this app picks woff2.
  const isPrecached = (file: string) => /\.(js|css|woff2)$/.test(file) && !onDemand.has(chunkName(file));

  return {
    name: "memos-service-worker",
    apply: "build",
    enforce: "post",
    buildStart() {
      this.emitFile({ type: "chunk", id: entry, fileName: "sw.js" });
    },
    generateBundle(_options, bundle) {
      const worker = bundle["sw.js"];
      if (worker?.type !== "chunk") {
        this.error("The service worker was not emitted as sw.js");
      }
      if (/^\s*(import|export)\b/m.test(worker.code)) {
        this.error("The service worker must be one self-contained script, but it imports or exports something");
      }
      // Eager imports must still work on a first offline start, even if the bundler
      // shares a dependency between a renderer and the app entry.
      const eager = new Set<string>();
      function includeImports(file: string) {
        if (eager.has(file)) return;
        eager.add(file);
        const output = bundle[file];
        if (output?.type !== "chunk") return;
        for (const child of output.imports) includeImports(child);
        for (const css of output.viteMetadata?.importedCss ?? []) eager.add(css);
        for (const asset of output.viteMetadata?.importedAssets ?? []) eager.add(asset);
      }
      for (const output of Object.values(bundle)) {
        if (output.type === "chunk" && output.isEntry && output !== worker) includeImports(output.fileName);
      }
      const renderer = /[/\\]node_modules[/\\](?:@pierre[/\\]highlights|katex)[/\\]/;
      const built = Object.keys(bundle)
        .filter((file) => {
          if (file === "sw.js") return false;
          if (eager.has(file)) return true;
          if (!isPrecached(file)) return false;
          const output = bundle[file];
          const sources = output.type === "chunk" ? [output.facadeModuleId ?? ""] : output.originalFileNames;
          return !(sources.length && sources.every((source) => renderer.test(source)));
        })
        .map((file) => `/${file}`);
      const precachedAssets = new Set(built);
      const onDemandAssets = Object.keys(bundle)
        .filter((file) => file.startsWith("assets/") && !precachedAssets.has(`/${file}`))
        .map((file) => `/${file}`)
        .sort();
      const publicFiles = readdirSync(publicDir).filter((file) => statSync(join(publicDir, file)).isFile());
      const precache = ["/index.html", ...publicFiles.map((file) => `/${file}`), ...built].sort();

      // Built files change name with their content. Public files keep theirs, so their
      // content goes into the version, and so does the worker's own code.
      const html = bundle["index.html"];
      if (html?.type !== "asset") this.error("The service worker requires the built index.html");
      const hash = createHash("sha256").update(precache.join("\n")).update(worker.code).update(html.source);
      for (const file of publicFiles) hash.update(readFileSync(join(publicDir, file)));
      hash.update(onDemandAssets.join("\n"));
      const manifest = { version: hash.digest("hex").slice(0, 12), precache, onDemandAssets };

      if (!worker.code.includes(MANIFEST_PLACEHOLDER)) {
        this.error(`The service worker does not read ${MANIFEST_PLACEHOLDER}`);
      }
      worker.code = worker.code.replaceAll(MANIFEST_PLACEHOLDER, JSON.stringify(manifest));

      const bytes = built.reduce((total, file) => {
        const output = bundle[file.slice(1)];
        return total + Buffer.byteLength(output.type === "chunk" ? output.code : output.source);
      }, Buffer.byteLength(html.source) + publicFiles.reduce((sum, file) => sum + statSync(join(publicDir, file)).size, 0));
      this.info(`service worker ${manifest.version}: ${precache.length} files precached, ${(bytes / 1024 / 1024).toFixed(2)} MiB`);
    },
  };
}
