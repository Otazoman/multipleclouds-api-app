import { IncomingMessage } from "node:http";

/** Thrown when a request body is larger than its limit. */
export class BodyTooLarge extends Error {}

/** True for a Content-Type of application/json; parameters such as charset are allowed. */
export const isJsonContentType = (header: string | undefined): boolean =>
  (header ?? "").split(";")[0].trim().toLowerCase() === "application/json";

/** Reads the body, stopping as soon as it exceeds the limit (also without Content-Length). */
export const readBody = (req: IncomingMessage, limit: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const cleanup = (): void => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", reject);
    };
    const onData = (chunk: Buffer): void => {
      size += chunk.length;
      if (size > limit) {
        cleanup();
        reject(new BodyTooLarge());
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = (): void => {
      cleanup();
      resolve(Buffer.concat(chunks));
    };
    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", reject);
  });
