import { copyFile, mkdir } from "node:fs/promises";
import * as esbuild from "esbuild";

const outdir = "dist/public";
const watch = process.argv.includes("--watch");

await mkdir(outdir, {
  recursive: true,
});
await Promise.all([
  copyFile("src/index.html", `${outdir}/index.html`),
  copyFile("src/styles.css", `${outdir}/styles.css`),
]);

const options = {
  entryPoints: [
    "src/main.ts",
  ],
  bundle: true,
  format: "esm",
  target: "es2022",
  outfile: `${outdir}/app.js`,
  minify: !watch,
  sourcemap: true,
  logLevel: "info",
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
