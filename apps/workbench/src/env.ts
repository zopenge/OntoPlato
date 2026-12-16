import path from "node:path";
import dotenv from "dotenv";
import { productRoot } from "./root";

// First import of the entrypoint: evaluated before any module reads config. Loads only product-root .env;
// dotenv does not overwrite existing process environment variables.
if (process.platform !== "win32" || process.env.ONTOPLATO_WIN10_DEV !== "1") {
  dotenv.config({ path: path.join(productRoot, ".env") });
}
