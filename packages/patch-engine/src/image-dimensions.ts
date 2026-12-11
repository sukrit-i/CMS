import fs from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const imageSize = require("image-size") as (input: Buffer) => { width?: number; height?: number };

export interface ImageDimensions {
  width: number;
  height: number;
}

export function readImageDimensions(absPath: string): ImageDimensions | null {
  try {
    const buf = fs.readFileSync(absPath);
    const size = imageSize(buf);
    if (!size.width || !size.height) return null;
    return { width: size.width, height: size.height };
  } catch {
    return null;
  }
}
