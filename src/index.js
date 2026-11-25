/**
 * Kumwai — entry point (plain Node rebuild, Nov 24, 2026).
 *
 * Run:  node --env-file=.env src/index.js
 * No build step. No bundler. Plain `node`, one line in the service file.
 *
 * Listens on port 4111 (env PORT), same as the Mastra build.
 * The live Mastra Kumwai stays untouched until Seth deploys this branch.
 */
import { env } from './config.js';
import { createServer } from './server.js';
import { ensureWorkspace } from './tools/workspace.js';

const server = createServer();

await ensureWorkspace();
server.listen(env.PORT, () => {
  console.log(`Kumwai (plain Node rebuild) listening on port ${env.PORT}`);
  console.log(`Model: ${env.OPENROUTER_MODEL} — key ${env.OPENROUTER_API_KEY ? 'present' : 'MISSING (live calls will fail with a clear error)'}`);
});

process.on('SIGTERM', () => {
  server.close(() => process.exit(0));
});
process.on('SIGINT', () => {
  server.close(() => process.exit(0));
});
