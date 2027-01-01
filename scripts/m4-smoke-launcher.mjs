import path from "node:path";
import { pathToFileURL } from "node:url";
import { startM4SmokeSetup } from "./m4-smoke-setup.mjs";

function printInstructions(ctx) {
  const lines = [
    "M4 isolated Nuvio Desktop smoke launcher",
    "========================================",
    "",
    `Local manifest URL: ${ctx.manifestUrl}`,
    `Catalog URL:        ${ctx.catalogUrl}`,
    `Addon stream endpoint: ${ctx.streamUrl}`,
    `Fixture URL:        ${ctx.fixtureUrl}`,
    `Fixture SHA-256:    ${ctx.fixtureSha256}`,
    `Fixture size:       ${ctx.fixtureSize} bytes`,
    "",
    "Install/use in the supported Nuvio Desktop build:",
    "  1. Open the Nuvio Desktop addon installation flow (supported build).",
    `  2. Add/import the local addon using the manifest URL: ${ctx.manifestUrl}`,
    "  3. Find the catalog entry and open the fixture series.",
    `  4. Open the episode and start playback.`,
    `  5. The stream URL should be: ${ctx.fixtureUrl}`,
    "",
    "Expected behavior: the play button must show real moving video, not a spinner",
    "or a resolved URL only. Seek to a later point and confirm playback resumes",
    "and reaches the end.",
    "",
    "The synthetic pattern video is a transport/player compatibility fixture only.",
    "It is not representative adult content.",
    "",
    "Shutdown: press Ctrl+C (or send SIGTERM). Both servers and the database",
    "are closed cleanly.",
    "",
    "Production defaults and src/index.ts are untouched. This launcher is",
    "test/local-development only and injects no production trust.",
  ];
  console.log(lines.join("\n"));
}

async function main() {
  let ctx;
  try {
    ctx = await startM4SmokeSetup();
  } catch (error) {
    console.error("Failed to start isolated M4 smoke setup:", error);
    process.exitCode = 1;
    return;
  }

  const shutdown = async (signal) => {
    console.log(`\nReceived ${signal}; shutting down...`);
    try {
      await ctx.shutdown();
    } catch (error) {
      console.error("Shutdown error:", error);
      process.exitCode = 1;
    }
    process.exit(0);
  };

  process.on("SIGINT", () => {
    void shutdown("SIGINT");
  });
  process.on("SIGTERM", () => {
    void shutdown("SIGTERM");
  });

  printInstructions(ctx);
  console.log("Running. Press Ctrl+C to stop.");
}

const invoked =
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (invoked) {
  void main();
}
