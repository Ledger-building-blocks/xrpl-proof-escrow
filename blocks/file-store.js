// SPDX-License-Identifier: Apache-2.0
import * as fs from "node:fs";
import { join, isAbsolute } from "node:path";
import { createHash } from "node:crypto";

function directory(dir) {
  if (!isAbsolute(dir)) throw new Error("use an absolute path under a trusted parent");
  try { fs.mkdirSync(dir, { mode: 0o700 }); }
  catch (e) { if (e.code !== "EEXIST") throw e; }
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077))
    throw new Error("expected an owner-only directory");
  return dir;
}

function filename(dir, kind, id) {
  if (typeof id !== "string" || !id) throw new Error("expected a nonempty string ID");
  return join(dir, kind + "-" + createHash("sha256").update(JSON.stringify(id)).digest("hex") + ".json");
}

function syncDirectory(dir) {
  const fd = fs.openSync(dir, "r");
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export class FileClaims {
  #dir;
  constructor(dir) { this.#dir = directory(dir); }
  claim(id) {
    const path = filename(this.#dir, "payout", id);
    let fd;
    try { fd = fs.openSync(path, "wx", 0o600); }
    catch (e) { if (e.code === "EEXIST") return false; throw e; }
    // Keep the reservation on write errors until the operator reconciles it.
    try { fs.writeFileSync(fd, JSON.stringify({ id })); fs.fsyncSync(fd); }
    finally { fs.closeSync(fd); }
    syncDirectory(this.#dir);
    return true;
  }
  release(id) {
    try { fs.unlinkSync(filename(this.#dir, "payout", id)); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
    syncDirectory(this.#dir);
  }
}
