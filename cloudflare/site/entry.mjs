import app from "./worker.js";
import release from "./release.json";
import { site } from "../cloudflare/site/worker.mjs";
export * from "./worker.js";
export default site(app, release.sha);
