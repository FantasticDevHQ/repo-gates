import { loadContext } from "../config.ts";
import { parseCheckAllArgs, runCheckAllAsync } from "../check-all.ts";

const parsed = parseCheckAllArgs(process.argv.slice(2), process.env);
if (parsed.error) {
  console.error(parsed.error);
  process.exitCode = 1;
} else {
  process.exitCode = await runCheckAllAsync(loadContext(), parsed.options);
}
