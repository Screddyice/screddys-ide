import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTimersPromises from "node:timers/promises";
import { callTelegram, readBotUsername } from "../../apps/server/src/telegram/api.ts";
import { looksLikeBotToken } from "../../apps/server/src/telegram/logic.ts";
import { createCloudBridge, pairingOwner, privateUpdates } from "./cloud.mjs";

const project = NodeFS.readFileSync(new URL("./project", import.meta.url), "utf8").trim();
if (!/^[a-f0-9-]{36}$/.test(project)) throw new Error("Missing project binding");
const cli = "/home/screddy/.local/bin/t3";

async function run(args, input) {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(
      cli,
      ["thread", ...args, "--json", "--log-level", "error"],
      {
        stdio: ["pipe", "pipe", "ignore"],
        timeout: 30000,
        env: {
          PATH: "/usr/local/bin:/usr/bin:/bin",
          HOME: "/home/screddy",
          T3CODE_HOME: "/home/screddy/.t3",
          XDG_RUNTIME_DIR: "/run/user/" + process.getuid(),
        },
      },
    );
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (part) => {
      output += part;
      if (output.length > 8388608) child.kill();
    });
    child.stdin.on("error", reject);
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) return reject(new Error("CLI unavailable"));
      try {
        resolve(JSON.parse(output));
      } catch {
        reject(new Error("Invalid CLI response"));
      }
    });
    child.stdin.end(input ?? "");
  });
}

const file = NodePath.join(
  process.env.STATE_DIRECTORY ?? "/var/lib/screddy-telegram",
  "state.json",
);
function store(state) {
  const temp = file + "." + process.pid + ".tmp";
  NodeFS.writeFileSync(temp, JSON.stringify(state), { mode: 0o600, flag: "wx", flush: true });
  NodeFS.renameSync(temp, file);
}
function api(token) {
  return async (method, params = {}) => {
    const result = await callTelegram(token, method, params);
    if (!result.ok) {
      if ([401, 403, 409].includes(result.status))
        throw new Error("bot unavailable", { cause: "stop" });
      throw new Error("Telegram unreachable");
    }
    return result.result;
  };
}
async function validate(call) {
  const me = await call("getMe");
  const name = readBotUsername(me);
  if (!me.is_bot || !Number.isSafeInteger(me.id) || !name || !/^\w{5,32}$/.test(name))
    throw new Error("Bot identity missing");
  if ((await call("getWebhookInfo")).url !== "")
    throw new Error("Other webhook active", { cause: "stop" });
  return me;
}
const updates = (call, offset, timeout) =>
  call("getUpdates", { offset, timeout, allowed_updates: ["message"] });
async function pair() {
  const [token, nonce] = NodeFS.readFileSync(0, "utf8").trim().split("\n");
  if (!looksLikeBotToken(token) || !/^[a-zA-Z0-9_-]{32}$/.test(nonce))
    throw new Error("Invalid setup");
  const call = api(token);
  const me = await validate(call);
  // Stop if a pre-existing bot has pending traffic. Never flush an unrelated inbox.
  if ((await updates(call, 0, 0)).length) throw new Error("Pending updates");
  console.log("BOT", me.username);
  let offset = 0;
  const end = Date.now() + 180000;
  while (Date.now() < end) {
    const batch = await updates(call, offset, 8);
    const owner = pairingOwner(batch, nonce, offset);
    offset = privateUpdates(batch).nextOffset ?? offset;
    if (!owner) continue;
    const state = { owner, bot: me.id, project, offset, seen: null };
    await createCloudBridge({
      state,
      project,
      run,
      save: () => store(state),
      send: () => {
        throw new Error("unexpected delivery");
      },
    }).scan();
    console.log("PAIRED");
    return;
  }
  throw new Error("Pairing expired");
}

async function check() {
  const sent = [];
  const state = { owner: 42, seen: null, offset: 0 };
  const bridge = createCloudBridge({
    state,
    project,
    run: async (args) => {
      if (!["list", "show"].includes(args[0])) throw new Error("Read-only check");
      return run(args);
    },
    send: async (text) => sent.push(text),
    save: () => {},
  });
  await bridge.scan();
  if (sent.length) throw new Error("Unexpected backlog");
  await bridge.update({
    update_id: 1,
    message: {
      text: "/threads",
      chat: { type: "private", id: 42 },
      from: { id: 42, is_bot: false },
    },
  });
  if (sent.length !== 1 || state.choices.length !== Math.min(15, state.seen.length))
    throw new Error("No result");
  console.log(
    "SRC CLI verified. Private /threads returned",
    state.choices.length,
    "eligible threads. No network messages sent.",
  );
}

async function serve() {
  const token = NodeFS.readFileSync(
    NodePath.join(process.env.CREDENTIALS_DIRECTORY, "screddy-telegram"),
    "utf8",
  ).trim();
  const state = JSON.parse(NodeFS.readFileSync(file, "utf8"));
  if (
    !Number.isSafeInteger(state.owner) ||
    state.owner <= 0 ||
    state.project !== project ||
    !Number.isSafeInteger(state.offset) ||
    state.offset < 1 ||
    !Array.isArray(state.seen)
  )
    throw new Error("Invalid binding");
  const call = api(token);
  const send = async (text) => {
    const result = await call("sendMessage", {
      chat_id: state.owner,
      text,
      protect_content: true,
      link_preview_options: { is_disabled: true },
    });
    return result.message_id;
  };
  const bridge = createCloudBridge({ state, project, run, save: () => store(state), send });
  let ready = false;
  let nextScan = 0;
  while (true) {
    try {
      if (!ready) {
        const me = await validate(call);
        if (me.id !== state.bot) throw new Error("Bot changed", { cause: "stop" });
        ready = true;
      }
      if (!state.welcomed) {
        await send(
          "Screddy is connected to SRC. Send /threads to choose a conversation or /new followed by your request.",
        );
        state.welcomed = true;
        store(state);
        console.log("Paired private chat verified. Telegram accepted the welcome.");
      }
      const batch = await updates(call, state.offset, 12);
      for (const raw of batch) {
        try {
          await bridge.update(raw);
        } catch (error) {
          if (error.cause === "stop") throw error;
          await send("I couldn’t confirm that request. Check /threads before trying it again.");
        }
      }
      if (Date.now() >= nextScan) {
        await bridge.scan();
        nextScan = Date.now() + 18000;
      }
    } catch (error) {
      if (error.cause === "stop") throw error;
      console.warn("SRC or Telegram unavailable. Retrying in 30 seconds.");
      await NodeTimersPromises.setTimeout(30000);
    }
  }
}
try {
  if (process.argv[2] === "check") await check();
  else if (process.argv[2] === "pair") await pair();
  else if (process.argv[2] === "serve") await serve();
  else process.exitCode = 2;
} catch {
  console.error(
    "Stopped safely. Check the SRC project, dedicated bot, private pairing and network. Existing bots with webhooks, queued updates or other pollers cannot be used.",
  );
  process.exitCode = 78;
}
