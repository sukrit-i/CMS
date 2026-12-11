import { buildApp } from "./server.js";

const port = Number(process.env["API_PORT"] ?? 4000);
const host = process.env["API_HOST"] ?? "127.0.0.1";

const app = await buildApp();
await app.listen({ port, host });
console.log(`WebPilot API listening on http://${host}:${port}`);
