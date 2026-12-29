import { createInterface } from "node:readline";
import { checkPasswordLength, hashPassword } from "./auth/password";

/**
 * `npm run -s hash-password`: asks for a password and prints its hash on
 * stdout (everything else goes to stderr), for scripts/user-set.sh.
 * On a terminal the password is not shown and is asked twice; otherwise
 * the first line of stdin is the password.
 */

const PASSWORD_PROMPT = "Password: ";
const REPEAT_PROMPT = "Repeat password: ";

/** Reads one line with echo off. Ctrl-C restores the terminal and exits. */
const readHidden = (prompt: string): Promise<string> =>
  new Promise((resolve) => {
    const stdin = process.stdin;
    let line = "";
    process.stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    const finish = (value: string): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.removeListener("data", onData);
      process.stderr.write("\n");
      resolve(value);
    };
    const onData = (chunk: string): void => {
      for (const char of chunk) {
        if (char === "\r" || char === "\n") {
          finish(line);
          return;
        }
        if (char === "\u0003") {
          stdin.setRawMode(false);
          process.stderr.write("\n");
          process.exit(130);
        }
        if (char === "\u007f" || char === "\b") {
          line = Array.from(line).slice(0, -1).join("");
        } else if (char >= " ") {
          line += char;
        }
      }
    };
    stdin.on("data", onData);
    stdin.resume();
  });

/** The first line of stdin, or "" at the end of the input. */
const readLine = (): Promise<string> =>
  new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin });
    // The first resolve wins: closing the interface emits "close" as well.
    rl.once("line", (line) => {
      resolve(line);
      rl.close();
    });
    rl.once("close", () => resolve(""));
  });

const main = async (): Promise<void> => {
  const terminal = process.stdin.isTTY === true;
  const password = terminal ? await readHidden(PASSWORD_PROMPT) : await readLine();
  if (!checkPasswordLength(password)) {
    throw new Error("Password must be 12 to 128 characters long");
  }
  if (terminal && (await readHidden(REPEAT_PROMPT)) !== password) {
    throw new Error("The passwords do not match");
  }
  process.stdout.write(`${await hashPassword(password)}\n`);
};

main().catch((error: Error) => {
  process.stderr.write(`${error.message}\n`);
  process.exit(1);
});
