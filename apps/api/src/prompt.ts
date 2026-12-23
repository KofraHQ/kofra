import { createInterface } from "node:readline";
import { Writable } from "node:stream";

const MIN_LENGTH = 12;

/** Reads one line from the terminal without showing what is typed. */
function askHidden(question: string, input: NodeJS.ReadableStream, output: NodeJS.WritableStream): Promise<string> {
  let muted = false;
  const quiet = new Writable({
    write(chunk, _enc, done) {
      if (!muted) output.write(chunk);
      done();
    },
  });
  const rl = createInterface({ input, output: quiet, terminal: true });
  return new Promise((resolve) => {
    rl.question(question, (answer) => {
      rl.close();
      output.write("\n");
      resolve(answer);
    });
    muted = true;
  });
}

/** Reads all of standard input and returns its first line. */
async function firstLine(input: NodeJS.ReadableStream): Promise<string> {
  let text = "";
  for await (const chunk of input) text += chunk.toString();
  return text.split(/\r?\n/, 1)[0] ?? "";
}

/**
 * Asks for a new password, typed twice at a terminal, or the first line of standard input when it is piped in
 * (`echo "$PW" | docker exec -i kofra kofra reset-password a@example.com`). Nothing is echoed or printed.
 */
export async function askNewPassword(
  input: NodeJS.ReadableStream & { isTTY?: boolean } = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<string> {
  let password: string;
  if (input.isTTY) {
    password = await askHidden("New password: ", input, output);
    if ((await askHidden("Type it again: ", input, output)) !== password) throw new Error("The passwords don't match. Nothing was changed.");
  } else {
    password = await firstLine(input);
  }
  if (password.length < MIN_LENGTH) throw new Error(`Use at least ${MIN_LENGTH} characters. Nothing was changed.`);
  if (password.length > 256) throw new Error("Use at most 256 characters. Nothing was changed.");
  return password;
}
