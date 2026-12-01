/** Reads a line from the terminal without echoing it. */
export function askHidden(prompt: string): Promise<string> {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    if (!stdin.isTTY) {
      // piped input (scripts/tests): just read a line
      let buf = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (c) => {
        buf += c;
        if (buf.includes("\n")) {
          stdin.pause();
          resolve(buf.split(/\r?\n/)[0]);
        }
      });
      return;
    }
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let pw = "";
    const onData = (ch: string) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n" || c === "\u0004") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolve(pw);
        }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f" || c === "\b") pw = pw.slice(0, -1);
        else pw += c;
      }
    };
    stdin.on("data", onData);
  });
}

