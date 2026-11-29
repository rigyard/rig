// scripts/evals/privacy.ts — the privacy scan of evals v2. A ledger line that names a private host, path, address or
// cluster cannot be committed. Copied from the v1 scan in scripts/evals-history.ts, which goes away with v1.

export const ALLOWED_HOSTS = ["github.com"];
/** Directories under ~/ that every user of a tool or OS has and that name no person and no machine. Any other ~/ path is flagged. */
export const ALLOWED_HOME_DIRS = [".claude", ".codex", ".agents", ".cursor", ".config", ".cache", ".vscode", "Library"];
const PRIVATE_TLDS = ["local", "lan", "internal", "home", "corp", "intra"];
const FILE_EXTENSIONS = new Set(
  "ts tsx js mjs cjs json jsonl md txt yml yaml toml sh py rb go rs java kt swift c h cpp lock log csv html css xml sql".split(" "),
);

const URL_HOST = /\b[a-z][a-z0-9+.-]*:\/\/(?:[^\s/@]*@)?([^\s/:?#"'<>)\]\\]+)/gi;
const HOST_PORT = /(?<![\w.-])((?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*|localhost):\d{1,5}(?!\w)/gi;
const LOCALHOST = /\blocalhost\b/i;
const PRIVATE_HOST = new RegExp(`(?<![\\w.-])((?:[a-z0-9-]+\\.)*[a-z0-9-]+\\.(?:${PRIVATE_TLDS.join("|")}))(?![\\w-]|\\.\\w)`, "gi");
const CLUSTER = new RegExp("k3" + "s|\\.ho" + "me\\.", "i");
const OCTET = "(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)";
const IPV4 = new RegExp(`(?<![\\w.])${OCTET}(?:\\.${OCTET}){3}(?![\\w]|\\.\\w)`);
const IPV6_CANDIDATE = /(?<![\w:])(?:[0-9a-f]{0,4}:){2,7}[0-9a-f]{0,4}(?![\w:])/gi;
const WINDOWS_PATH = /(?<!\w)[a-z]:[\\/]{1,2}Users[\\/]/i;
const ABSOLUTE_PATH = new RegExp("(?<![\\w.~-])/(?:Users|home|private|tmp|var/folders|Volumes)(?![\\w-])");
const HOME_PATH = new RegExp(`(?<!\\w)~/(?!(?:${ALLOWED_HOME_DIRS.map((d) => d.replace(".", "\\.")).join("|")})(?![\\w.-]))`);

function isIpv6(candidate: string): boolean {
  const groups = candidate.split(":");
  const hex = (g: string): boolean => g === "" || /^[0-9a-f]{1,4}$/i.test(g);
  if (!groups.every(hex)) return false;
  const doubled = candidate.split("::").length - 1;
  if (doubled > 1 || candidate.includes(":::")) return false;
  if (doubled === 1) return groups.some((g) => g !== "") && groups.filter((g) => g !== "").length <= 7;
  return groups.length === 8 && groups.every((g) => g !== "");
}

/**
 * What the privacy gate rejects in a committed text, as one finding per class: URL hosts other than ALLOWED_HOSTS,
 * host:port pairs, localhost, hostnames under a private top-level name, IPv4 and IPv6 addresses, absolute local paths,
 * ~/ paths outside ALLOWED_HOME_DIRS, and cluster names. A bare hostname with no scheme, port or private suffix is not
 * detectable and passes.
 */
export function scanPrivacy(content: string): string[] {
  const findings = new Set<string>();
  for (const m of content.matchAll(URL_HOST)) {
    const host = (m[1] ?? "").toLowerCase();
    if (!ALLOWED_HOSTS.includes(host)) findings.add(`URL host ${host}`);
  }
  for (const m of content.matchAll(HOST_PORT)) {
    const host = (m[1] ?? "").toLowerCase();
    const tld = host.split(".").pop() ?? "";
    if (!ALLOWED_HOSTS.includes(host) && !FILE_EXTENSIONS.has(tld)) findings.add(`host:port ${host}`);
  }
  if (LOCALHOST.test(content)) findings.add("localhost");
  for (const m of content.matchAll(PRIVATE_HOST)) findings.add(`private host ${(m[1] ?? "").toLowerCase()}`);
  if (IPV4.test(content) || [...content.matchAll(IPV6_CANDIDATE)].some((m) => isIpv6(m[0]))) findings.add("IP address");
  if (ABSOLUTE_PATH.test(content) || WINDOWS_PATH.test(content)) findings.add("absolute local path");
  if (HOME_PATH.test(content)) findings.add("home path");
  if (CLUSTER.test(content)) findings.add("cluster name");
  return [...findings];
}
