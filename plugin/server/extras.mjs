// Packages that only some tools need, kept out of the plugin itself: the Modal client for the cloud
// machine and the ngrok agent for public previews. They are installed once, outside the plugin, by the user.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

export const HOME = process.env.ODGRA_EXTRAS || path.join(os.homedir(), ".odgra", "extras");
export const VERSIONS = { modal: "0.12.1", "@ngrok/ngrok": "1.8.1" };
export const install = (names) =>
  `npm install --prefix "${HOME}" ${names.map((n) => `${n}@${VERSIONS[n]}`).join(" ")}`;

export function need(name, why) {
  if (!fs.existsSync(path.join(HOME, "node_modules", ...name.split("/"), "package.json")))
    throw Error(`${why} needs the package ${name}. Ask the user to run once: ${install([name])}`);
  return createRequire(path.join(HOME, "index.js"))(name);
}
