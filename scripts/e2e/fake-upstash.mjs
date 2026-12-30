/**
 * An Upstash REST server on 127.0.0.1 for the app under test. The commands are those of the fake that the unit tests use;
 * this adds the address, a way to load and to look at what is stored, and commands that fail on request.
 */
import http from "node:http";

import { tsImport } from "tsx/esm/api";

import { listenOnFreePort, readBody } from "./lib/http.mjs";

export async function startFakeUpstash() {
  const { createFakeUpstash } = await tsImport("../../src/core/store/fake-upstash.ts", import.meta.url);
  const fake = createFakeUpstash();
  const refusals = new Set();

  const server = http.createServer(async (request, response) => {
    const body = await readBody(request);
    let answer;
    try {
      const parsed = JSON.parse(body);
      const commands = Array.isArray(parsed[0]) ? parsed : [parsed];
      if (commands.some((command) => [...refusals].some((test) => test(command.map(String))))) {
        answer = Response.json({ error: "ERR max daily request limit exceeded" }, { status: 400 });
      } else {
        answer = await fake.fetch(`${fake.url}${request.url}`, {
          method: request.method,
          headers: Object.fromEntries(Object.entries(request.headers).filter(([, value]) => typeof value === "string")),
          body,
        });
      }
    } catch (error) {
      answer = Response.json({ error: `ERR ${error.message}` }, { status: 400 });
    }
    response.writeHead(answer.status, { "content-type": "application/json" });
    response.end(await answer.text());
  });
  const port = await listenOnFreePort(server);

  /** Carries out commands without the network, for the harness itself. */
  async function run(commands) {
    if (commands.length === 0) return [];
    const answer = await fake.fetch(`${fake.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${fake.token}` },
      body: JSON.stringify(commands),
    });
    return (await answer.json()).map(({ result }) => result);
  }

  return {
    url: `http://127.0.0.1:${port}`,
    token: fake.token,
    keys: fake.keys,
    dump: fake.dump,
    ttl: fake.ttl,
    run,
    /** Removes the keys that pass `test`; all of them without one. */
    forget: (test = () => true) => run(fake.keys().filter(test).map((key) => ["DEL", key])),
    /** Loads records of a seed: `{ key, value, ttl }`, where `value` is a text or a list of fields and texts. */
    load: (records) =>
      run(
        records.flatMap(({ key, value, ttl }) =>
          typeof value === "string" ? [["SET", key, value, "EX", ttl]] : [["HSET", key, ...value.flat()], ["EXPIRE", key, ttl]],
        ),
      ),
    /** Commands that pass `test` fail until the returned function is called. */
    refuse(test) {
      refusals.add(test);
      return () => refusals.delete(test);
    },
    async close() {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
