#!/usr/bin/env node

// gtfs-departures CLI. Parses process.argv directly — the surface is small
// enough that a dedicated arg parser would be more machinery than it's worth.
// All human-facing output goes through the ui module (stderr); stdout carries a
// concise, script-parseable summary.

import { buildBundle } from "../src/index.js";
import { ui } from "../src/cli/ui.js";

const USAGE = `gtfs-departures — turn a GTFS feed into lazy-loadable departures, patterns and shapes

Usage:
  npx gtfs-departures --url <FEED_URL> [--include <list>] [--out <DIR>] [--minify]

Options:
  --url <FEED_URL>   Direct URL to a zipped GTFS feed (required).
  --include <list>   Comma-separated GTFS tables to also emit as raw 1:1 JSON
                     under raw/ (e.g. --include agency,fares). Off by default.
  --out <DIR>        Output directory for the bundle (default: current folder).
  --minify           Write every JSON file without optional whitespace. Smaller
                     bundles, same data; off by default (pretty, diff-able).
  -h, --help         Show this help.

Examples:
  npx gtfs-departures --url https://example.com/gtfs.zip
  npx gtfs-departures --url https://example.com/gtfs.zip --include agency,fares
  npx gtfs-departures --url https://example.com/gtfs.zip --minify

Build your command:
  https://gtfs-departures.livetagus.pt
`;

function parseArgs(argv) {
  const args = { url: null, out: null, include: [], minify: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") args.help = true;
    else if (arg === "--url") args.url = argv[++i] ?? null;
    else if (arg === "--out") args.out = argv[++i] ?? null;
    else if (arg === "--minify") args.minify = true;
    else if (arg === "--include") {
      const list = argv[++i] ?? "";
      args.include = list
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    ui.header("gtfs-departures");
    ui.error(err.message);
    process.stderr.write(`\n${USAGE}`);
    process.exit(1);
  }

  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (!args.url) {
    ui.header("gtfs-departures");
    ui.error("--url is required.");
    process.stderr.write(`\n${USAGE}`);
    process.exit(1);
  }

  ui.header("gtfs-departures", "GTFS → departures · patterns · shapes");

  try {
    ui.section("build");
    const { outputDir, minified, counts, shards, includedRaw, warnings } =
      await buildBundle({
        url: args.url,
        outDir: args.out ?? process.cwd(),
        include: args.include,
        minify: args.minify,
        onProgress: (message) => ui.step(message, "run"),
      });

    const rows = [
      ["stops", counts.stops],
      ["routes", counts.routes],
      ["trips", counts.trips],
      ["patterns", counts.patterns],
      ["shapes", counts.shapes],
      [
        "shards",
        `${shards.stops} stop · ${shards.patterns} pattern · ${shards.shapes} shape`,
      ],
    ];
    if (includedRaw.length > 0)
      rows.push(["raw tables", includedRaw.join(", ")]);
    rows.push(["json", minified ? "minified" : "pretty"]);
    ui.summary("bundle", rows);
    ui.kv("output", outputDir);
    ui.note("Open view.html inside the bundle to browse it.");
    ui.warnings(warnings);
    ui.blank();

    process.stdout.write(`${outputDir}\n`);
    process.stdout.write(
      `stops=${counts.stops} routes=${counts.routes} trips=${counts.trips} ` +
        `patterns=${counts.patterns} shapes=${counts.shapes}\n`,
    );
  } catch (err) {
    ui.blank();
    ui.error(err.message);
    process.exit(1);
  }
}

main();
