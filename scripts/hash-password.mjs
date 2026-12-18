#!/usr/bin/env node
// Generates a scrypt password hash for LEAD_RECOVERY_USERS_JSON.
// Usage: LEAD_RECOVERY_NEW_PASSWORD='...' npm run hash-password
// The password is read from the environment so it never lands in
// shell history as a command argument. Only the hash is printed.
import { randomBytes, scrypt } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);
const password = process.env.LEAD_RECOVERY_NEW_PASSWORD;

if (!password || password.length > 256) {
  console.error(
    "Set LEAD_RECOVERY_NEW_PASSWORD (1 to 256 characters) and run again.",
  );
  process.exit(1);
}

const salt = randomBytes(16);
const hash = await scryptAsync(password, salt, 64, {
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 256 * 1024 * 1024,
});
console.log(
  ["scrypt", "16384", "8", "1", salt.toString("base64url"), hash.toString("base64url")].join("$"),
);
