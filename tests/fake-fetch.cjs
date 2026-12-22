// Preloaded with `node --require` so check-links.mjs fetches canned responses instead of the network.
// FAKE_FETCH points to a JSON file: { "<url>": { status, headers, body } }. Any other URL fails like a DNS miss.
const fs = require("node:fs");

const responses = JSON.parse(fs.readFileSync(process.env.FAKE_FETCH, "utf8"));
globalThis.fetch = async (url) => {
  const r = responses[url];
  if (!r) throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
  return new Response(r.body ?? "", { status: r.status ?? 200, headers: r.headers });
};
