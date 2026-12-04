// The RTs to serve, from the environment. Several (router.mjs): RT_INSTANCES=helpdesk,bpms, and for
// each RT_URL_<NAME>, RT_TOKEN_<NAME> or RT_TOKEN_FILE_<NAME>, and optionally RT_ABOUT_<NAME> (what
// that RT holds, for the model). NAME is the instance name in capitals, other characters as _.
// Without RT_INSTANCES, one, from RT_URL and RT_TOKEN as mcp-server-rt reads them.
import { readFileSync } from "node:fs";

const OWN_VARIABLES = /^(RT_INSTANCES|RT_(URL|TOKEN|TOKEN_FILE|ABOUT)_.+)$/;

// [{ name, about, env }]: env is what that RT's mcp-server-rt gets beside the rest of the environment.
// Throws on a missing or contradictory setting.
export function instancesFromEnv(env) {
  if (!env.RT_INSTANCES) return [{ name: "rt", env: {} }];
  const names = env.RT_INSTANCES.split(",").map((n) => n.trim()).filter(Boolean);
  if (new Set(names).size !== names.length) throw new Error(`RT_INSTANCES names repeat: ${env.RT_INSTANCES}`);
  return names.map((name) => {
    const suffix = name.toUpperCase().replace(/[^A-Z0-9]/g, "_");
    const url = env[`RT_URL_${suffix}`];
    if (!url) throw new Error(`RT_URL_${suffix} is not set`);
    let token = env[`RT_TOKEN_${suffix}`];
    const tokenFile = env[`RT_TOKEN_FILE_${suffix}`];
    if (token && tokenFile) throw new Error(`set RT_TOKEN_${suffix} or RT_TOKEN_FILE_${suffix}, not both`);
    if (tokenFile) token = readFileSync(tokenFile, "utf8").trim();
    if (!token) throw new Error(`no token for ${name}: set RT_TOKEN_${suffix} or RT_TOKEN_FILE_${suffix}`);
    return { name, about: env[`RT_ABOUT_${suffix}`], env: { RT_URL: url, RT_TOKEN: token } };
  });
}

// The environment for one RT's mcp-server-rt: only its own URL and token, none of the others'.
export function serverEnv(env, instance) {
  const rest = Object.fromEntries(Object.entries(env).filter(([k]) => !OWN_VARIABLES.test(k)));
  return { ...rest, ...instance.env };
}
