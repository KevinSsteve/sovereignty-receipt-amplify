// Network and console tripwires for the Task 8.2 /api/infer tests.
//
// Import this module FIRST in a test file. ES modules evaluate their
// imports in order, so these tripwires are installed before any module under
// test (and its dependencies, such as the AWS SDK, pg or db-js) evaluates.
// Every attempt is recorded and refused; the tests assert that the counts
// stay zero.

import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";

export const network = { attempts: [] };
export const consoleCalls = [];

/** @param {string} kind */
function refuse(kind) {
  return function refused() {
    network.attempts.push(kind);
    throw new Error(`network disabled in tests (${kind})`);
  };
}

globalThis.fetch = async () => {
  network.attempts.push("fetch");
  throw new Error("network disabled in tests (fetch)");
};
net.Socket.prototype.connect = refuse("net.connect");
net.connect = refuse("net.connect");
net.createConnection = refuse("net.createConnection");
tls.connect = refuse("tls.connect");
http.request = refuse("http.request");
http.get = refuse("http.get");
https.request = refuse("https.request");
https.get = refuse("https.get");
dns.lookup = refuse("dns.lookup");
dns.promises.lookup = refuse("dns.promises.lookup");

for (const method of ["log", "info", "warn", "error", "debug", "trace"]) {
  console[method] = (...args) => consoleCalls.push([method, args]);
}
