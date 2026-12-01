import { parseArgs } from "node:util";
import { getDb } from "../src/db";
import { resetPassword } from "../src/auth/service";
import { MIN_PASSWORD_LENGTH } from "../src/auth/password";
import { askHidden } from "./prompt";

async function main() {
  const { values } = parseArgs({ options: { email: { type: "string" } } });
  if (!values.email) {
    console.error("Usage: npm run user:reset -- --email you@example.com");
    process.exit(1);
  }
  const pw = await askHidden(`New password (min ${MIN_PASSWORD_LENGTH} characters, not shown): `);
  resetPassword(getDb(), values.email, pw);
  console.log(`Password changed for ${values.email.toLowerCase()}. Other devices were signed out.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
