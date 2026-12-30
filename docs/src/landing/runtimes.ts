import { engines } from "../../../package.json";

/** Every place tslog runs, with its marks from /assets/logos. */
export const runtimes = [
  { name: "Node.js", logos: ["nodejs"], code: "npm install tslog", note: `Needs Node.js ${engines.node.match(/\d+/)?.[0]} or newer.` },
  { name: "Bun", logos: ["bun"], code: "bun add tslog", note: "Works without any setup." },
  { name: "Deno", logos: ["deno"], code: 'import { Logger } from "npm:tslog";', note: "There is no install step." },
  { name: "React Native", logos: ["react"], code: "npm install tslog", note: "Runs on Hermes and JSC. Metro picks the right build." },
  { name: "Workers", logos: ["cloudflare-workers"], code: "npm install tslog", note: "For request ids, set contextStorage." },
  {
    name: "Browsers",
    logos: ["chrome", "safari", "firefox", "edge"],
    code: 'import { Logger } from "https://esm.sh/tslog";',
    note: "With a bundler, npm install tslog works too.",
  },
];
