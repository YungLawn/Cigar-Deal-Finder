import { parseArgs } from "node:util";
import { getDb } from "../src/db";
import { createUser } from "../src/auth/service";
import { MIN_PASSWORD_LENGTH } from "../src/auth/password";
import { askHidden } from "./prompt";

async function main() {
  const { values } = parseArgs({
    options: { email: { type: "string" }, username: { type: "string" }, name: { type: "string" }, admin: { type: "boolean", default: false } },
  });
  if (!values.email || !values.name) {
    console.error('Usage: npm run user:add -- --email you@example.com --name "Your Name" [--username handle] [--admin]');
    process.exit(1);
  }
  const pw = await askHidden(`Password (min ${MIN_PASSWORD_LENGTH} characters, not shown): `);
  createUser(getDb(), { email: values.email, name: values.name, username: values.username, password: pw, isAdmin: values.admin }, new Date());
  console.log(`Created ${values.admin ? "admin " : ""}user ${values.email.toLowerCase()}.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
