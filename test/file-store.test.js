// SPDX-License-Identifier: Apache-2.0
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, statSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FileClaims } from "../blocks/file-store.js";
const insert = file => new FileClaims(file).claim("sample");

if (process.argv[2]) {
  process.exitCode = insert(process.argv[2]) ? 0 : 2;
} else {
  const dir = mkdtempSync(join(tmpdir(),"store-"));
  const file = join(dir,"records");
  try {
    const run = () => new Promise((resolve,reject) => {
      spawn(process.execPath,[process.argv[1],file],{stdio:"inherit"}).on("error",reject).on("exit",resolve);
    });
    assert.deepEqual((await Promise.all([run(),run()])).sort(),[0,2]);
    assert.equal(await run(),2);
    const claims = new FileClaims(file);
    claims.release("sample");
    assert.equal(claims.claim("sample"), true);
    assert.equal(claims.claim("independent"), true);
    claims.release("sample");
    assert.equal(new FileClaims(file).claim("independent"), false);
    assert.equal(statSync(file).mode & 0o777, 0o700);
    const names = readdirSync(file);
    assert.equal(names.length, 1);
    for (const name of names) assert.equal(statSync(join(file,name)).mode & 0o777, 0o600);
    console.log("one writer accepted, duplicate and restart refused");
  } finally { rmSync(dir,{recursive:true,force:true}); }
}
