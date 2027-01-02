// @effect-diagnostics nodeBuiltinImport:off -- The same-user Cursor CLI owns the signed-in profile.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as Schema from "effect/Schema";

import { obj } from "./sources.ts";

const execute = NodeUtil.promisify(NodeChildProcess.execFile);

export class PersonalCloudError extends Schema.TaggedError<
  PersonalCloudError,
  { readonly brand: unique symbol }
>()("PersonalCloudError", { message: Schema.String }) {}

export async function readPersonalCloudAgents(home: string) {
  const cli = NodePath.join(home, ".local/bin/cursor-agent-personal");
  const signal = AbortSignal.timeout(15_000);
  const query = async (args: string[]) => {
    const command = execute(cli, args, {
      cwd: home,
      signal,
      maxBuffer: 2 * 1024 * 1024,
      env: {
        HOME: home,
        LANG: "en_US.UTF-8",
        NO_COLOR: "1",
        PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin",
      },
    });
    command.child.stdin?.end();
    return (await command).stdout;
  };
  // Match the identity already pinned by the account usage monitor. Never use the default team profile.
  const checkAccount = async () => {
    const expected = (
      await NodeFSP.readFile(
        NodePath.join(home, ".local/state/account-usage/.grok-cloud-personal-pin"),
        "utf8",
      )
    ).trim();
    const profile = obj(JSON.parse(await query(["whoami", "--format", "json"])));
    const id = obj(profile.userInfo).userId;
    if (
      profile.isAuthenticated !== true ||
      !(Number.isSafeInteger(id) || (typeof id === "string" && id)) ||
      NodeCrypto.createHash("sha256").update(String(id)).digest("hex") !== expected
    ) {
      throw new PersonalCloudError({
        message:
          "The personal Cursor account doesn’t match. Check the signed-in profile, then refresh.",
      });
    }
  };
  try {
    await checkAccount();
    const result = await query(["cloud", "list", "--format", "json", "--limit", "100"]);
    await checkAccount();
    return result;
  } catch (error) {
    if (isPersonalCloudError(error)) throw error;
    throw new PersonalCloudError({
      message: signal.aborted
        ? "The cloud agent list timed out. Refresh activity to try again."
        : "Couldn’t read the personal cloud agent list. Check the Cursor CLI sign-in on this Mac.",
    });
  }
}

export const isPersonalCloudError = Schema.is(PersonalCloudError);
