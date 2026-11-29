import { spawnSync } from "node:child_process";
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { devNull, tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

const manifestPath = "OSS-MANIFEST.txt";
const overridePrefix = "oss/overrides/";
const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const gitEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => !key.toUpperCase().startsWith("GIT_")),
);
gitEnv.GIT_CONFIG_NOSYSTEM = "1";
gitEnv.GIT_CONFIG_GLOBAL = devNull;
gitEnv.GIT_NO_REPLACE_OBJECTS = "1";

function git(cwd, args, { input, encoding = "utf8", codes = [0], env = gitEnv } = {}) {
  const result = spawnSync("git", args, {
    cwd,
    input,
    encoding,
    env,
    maxBuffer: 128 * 1024 * 1024,
  });
  if (result.error || !codes.includes(result.status)) {
    throw new Error(`Git ${args[0]} failed (${result.error?.code ?? result.status}).`);
  }
  return result.stdout;
}

function lines(value) {
  return value.split(/\r?\n/u).flatMap((line, index) => {
    const text = line.trim();
    return text && !text.startsWith("#") ? [{ text, number: index + 1 }] : [];
  });
}

function parsePolicies(root, head) {
  const allowlist = git(root, ["show", `${head}:oss/allowlist.txt`]);
  const versionPath = "oss/package-version.txt";
  const version = git(root, ["ls-tree", "--name-only", head, "--", versionPath])
    ? git(root, ["show", `${head}:${versionPath}`]).trim()
    : undefined;
  if (version !== undefined && !/^(?:0|[1-9]\d*)(?:\.(?:0|[1-9]\d*)){2}$/u.test(version)) {
    throw new Error(`Expected a release version in ${versionPath}.`);
  }
  const patterns = lines(git(root, ["show", `${head}:oss/scan-patterns.txt`])).map(
    ({ text, number }) => {
      try {
        const regex = new RegExp(text, "giu");
        if (regex.test("")) throw new Error();
        return { text, regex, number };
      } catch {
        throw new Error(`Invalid regex at oss/scan-patterns.txt:${number}.`);
      }
    },
  );
  if (!patterns.length) throw new Error("oss/scan-patterns.txt has no scan rules.");

  const exceptions = new Map();
  const rawExceptions = git(root, ["ls-tree", "--name-only", head, "--", "oss/scan-allow.txt"]);
  if (!rawExceptions) return { allowlist, patterns, exceptions, version };
  for (const { text, number } of lines(git(root, ["show", `${head}:oss/scan-allow.txt`]))) {
    const separator = text.indexOf(":");
    const path = text.slice(0, separator);
    const rule = patterns.find(({ text: pattern }) => text.startsWith(`${path}:${pattern}:`));
    const note = rule ? text.slice(separator + rule.text.length + 2) : "";
    if (separator < 1 || !rule || !note.trim()) {
      throw new Error(`Expected path:regex:reason at oss/scan-allow.txt:${number}.`);
    }
    if (!exceptions.has(path)) exceptions.set(path, new Map());
    const fileRules = exceptions.get(path);
    if (!note.startsWith("literal=")) {
      fileRules.set(rule.number, null);
      continue;
    }
    const [literalJson, reason] = note.slice("literal=".length).split("\t", 2);
    let literal;
    try {
      literal = JSON.parse(literalJson);
      if (
        typeof literal !== "string" ||
        !reason?.trim() ||
        !Array.from(literal.matchAll(rule.regex)).some(([match]) => match === literal)
      )
        throw new Error();
    } catch {
      throw new Error(`Expected literal=<JSON string><tab>reason at oss/scan-allow.txt:${number}.`);
    }
    if (!fileRules.has(rule.number)) fileRules.set(rule.number, new Set());
    fileRules.get(rule.number)?.add(literal.normalize("NFC").toLowerCase());
  }
  return { allowlist, patterns, exceptions, version };
}

function matchAllowlist(allowlist, paths) {
  const scratch = mkdtempSync(join(tmpdir(), "posada-oss-policy-"));
  try {
    git(scratch, ["init", "--quiet", "--template="]);
    writeFileSync(join(scratch, ".gitignore"), allowlist);
    if (!paths.length) return new Set();
    const matches = git(
      scratch,
      ["-c", "core.ignoreCase=false", "check-ignore", "--no-index", "-z", "--stdin"],
      { input: `${paths.join("\0")}\0`, codes: [0, 1] },
    );
    return new Set(matches.split("\0").filter(Boolean));
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

function repoEntries(root, head) {
  const listing = git(root, ["ls-tree", "-rz", head], { encoding: null });
  return decoder
    .decode(listing)
    .split("\0")
    .filter(Boolean)
    .map((entry) => {
      const tab = entry.indexOf("\t");
      const [mode, , hash] = entry.slice(0, tab).split(" ");
      return { mode, hash, path: entry.slice(tab + 1) };
    });
}

function safePath(path, patterns) {
  const normalizedPath = path.normalize("NFC");
  return patterns.some(({ regex }) => normalizedPath.match(regex))
    ? "[redacted path]"
    : JSON.stringify(path);
}

function validatePath(entry, patterns) {
  const { path, mode } = entry;
  const parts = path.split("/");
  const reserved = parts.some((part) => {
    const lower = part.toLowerCase();
    return (
      ["", ".", "..", ".git", ".private", ".backups"].includes(lower) ||
      (lower.startsWith(".env") && part !== ".env.example")
    );
  });
  if (
    reserved ||
    /[\\:\u0000-\u001f\u007f]/u.test(path) ||
    /\.xlsx$/iu.test(path) ||
    parts[0].toLowerCase() === "oss" ||
    path.toLowerCase() === manifestPath.toLowerCase()
  ) {
    throw new Error(`Forbidden export path ${safePath(path, patterns)}.`);
  }
  if (!["100644", "100755"].includes(mode)) {
    throw new Error(`Expected a regular tracked file at ${safePath(path, patterns)}.`);
  }
}

function planExport(root, head, { allowlist, patterns }) {
  const tracked = repoEntries(root, head);
  const candidates = tracked.filter(({ path }) => !path.startsWith("oss/"));
  const included = matchAllowlist(
    allowlist,
    candidates.map(({ path }) => path),
  );
  const selected = new Map(
    candidates
      .filter(({ path }) => included.has(path))
      .map((entry) => [entry.path, { ...entry, source: "allowlist" }]),
  );
  let overrides = 0;
  for (const entry of tracked) {
    if (!entry.path.startsWith(overridePrefix)) continue;
    const path = entry.path.slice(overridePrefix.length);
    selected.set(path, { ...entry, path, source: "override" });
    overrides++;
  }
  const entries = [...selected.values()].sort((a, b) => (a.path < b.path ? -1 : 1));
  const byPath = new Set(entries.map(({ path }) => path));
  for (const entry of entries) {
    validatePath(entry, patterns);
    for (let parent = dirname(entry.path); parent !== "."; parent = dirname(parent)) {
      if (byPath.has(parent)) {
        throw new Error(`Export file conflicts with a directory at ${safePath(parent, patterns)}.`);
      }
    }
  }
  console.log(`HEAD paths: ${tracked.length}`);
  console.log(`Allowlist matches: ${included.size}; override inputs: ${overrides}`);
  console.log(
    `Included outputs: ${entries.length}; excluded HEAD paths: ${tracked.length - included.size - overrides}`,
  );
  return entries;
}

function readBlobs(root, entries) {
  if (!entries.length) return;
  const objects = git(root, ["cat-file", "--batch"], {
    input: entries.map(({ hash }) => `${hash}\n`).join(""),
    encoding: null,
  });
  let offset = 0;
  for (const entry of entries) {
    const headerEnd = objects.indexOf(10, offset);
    const [hash, type, size] = objects.toString("ascii", offset, headerEnd).split(" ");
    const end = headerEnd + 1 + Number(size);
    if (headerEnd < offset || hash !== entry.hash || type !== "blob" || objects[end] !== 10) {
      throw new Error("Could not read a complete export blob from Git.");
    }
    entry.bytes = objects.subarray(headerEnd + 1, end);
    offset = end + 1;
  }
}

function inspect(entries, { patterns, exceptions }) {
  let findings = 0;
  const review = [];
  for (const { path, bytes } of entries) {
    const displayPath = safePath(path, patterns);
    const report = (text, marker) => {
      const normalizedText = text.normalize("NFC");
      for (const { regex, number } of patterns) {
        const allowed = marker === "path" ? undefined : exceptions.get(path)?.get(number);
        if (allowed === null) continue;
        if (
          !Array.from(normalizedText.matchAll(regex)).some(
            ([match]) => !allowed?.has(match.toLowerCase()),
          )
        )
          continue;
        console.log(`${displayPath}:${marker}:scan-patterns.txt:${number} [match redacted]`);
        findings++;
      }
    };
    report(path, "path");

    const image = /\.(?:png|jpe?g|gif|webp|avif|ico|bmp|svg|tiff?|heic|heif)$/iu.test(path);
    let text;
    try {
      if (!bytes.includes(0)) text = decoder.decode(bytes);
    } catch {
      // Non-UTF-8 content is listed for manual review.
    }
    if (image || text === undefined) review.push(displayPath);
    text?.split(/\r?\n/u).forEach((line, index) => report(line, index + 1));
  }

  console.log(`Images and binaries for manual review: ${review.length}`);
  for (const path of review) console.log(`  ${path}`);
  console.log(`Unapproved findings: ${findings}`);
  return findings;
}

function isWithin(root, path) {
  const relation = relative(root, path);
  return (
    relation === "" ||
    (!isAbsolute(relation) && relation !== ".." && !relation.startsWith(`..${sep}`))
  );
}

function outputPath(input, root) {
  const requested = resolve(input);
  let ancestor = requested;
  let suffix = [];
  for (;;) {
    try {
      lstatSync(ancestor);
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      suffix.unshift(relative(dirname(ancestor), ancestor));
      ancestor = dirname(ancestor);
    }
  }
  const existing = realpathSync(ancestor);
  const output = join(existing, ...suffix);
  if (isWithin(root, requested) || isWithin(root, output)) {
    throw new Error("Output must be outside the source repository.");
  }
  if (!suffix.length && readdirSync(existing).length) {
    throw new Error("Output directory is not empty.");
  }
  return output;
}

function makeManifest(entries) {
  const rows = entries.map(({ source, path }) => `${source}\t${path}\n`);
  return {
    path: manifestPath,
    mode: "100644",
    bytes: Buffer.from(`# Source\tPath\n${rows.join("")}`),
  };
}

function applyPackageVersion(entries, version) {
  if (version === undefined) return;
  const entry = entries.find(({ path }) => path === "package.json");
  if (!entry) throw new Error("The release version requires package.json in the export.");
  const packageJson = JSON.parse(decoder.decode(entry.bytes));
  packageJson.version = version;
  entry.bytes = Buffer.from(`${JSON.stringify(packageJson, null, 2)}\n`);
  entry.source = "release-version";
}

function writeExport(output, entries, values, version) {
  mkdirSync(dirname(output), { recursive: true });
  const staging = mkdtempSync(join(dirname(output), ".posada-oss-"));
  try {
    for (const { path, mode, bytes } of entries) {
      const target = join(staging, path);
      mkdirSync(dirname(target), { recursive: true });
      writeFileSync(target, bytes, { flag: "wx", mode: mode === "100755" ? 0o755 : 0o644 });
    }
    if (values["init-git"]) {
      git(staging, ["init", "--quiet", "--template=", "--initial-branch=main"]);
      git(staging, ["add", "--force", "--all"]);
      const identity = {
        ...gitEnv,
        GIT_AUTHOR_NAME: values["author-name"],
        GIT_AUTHOR_EMAIL: values["author-email"],
        GIT_COMMITTER_NAME: values["author-name"],
        GIT_COMMITTER_EMAIL: values["author-email"],
      };
      const message = version
        ? `PosadaOS v${version} open-source release`
        : "PosadaOS open-source export";
      git(staging, ["commit", "--quiet", "--message", message], { env: identity });
    }
    renameSync(staging, output);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}

function main() {
  const { values } = parseArgs({
    options: {
      out: { type: "string" },
      "dry-run": { type: "boolean" },
      "init-git": { type: "boolean" },
      "author-name": { type: "string", default: "PosadaOS contributors" },
      "author-email": { type: "string", default: "noreply@posadaos.invalid" },
    },
  });
  if (!values.out)
    throw new Error(
      "Usage: pnpm oss:export --out <dir> [--dry-run] [--init-git] [--author-name <name> --author-email <email>]",
    );
  const root = realpathSync(git(process.cwd(), ["rev-parse", "--show-toplevel"]).trimEnd());
  const output = outputPath(values.out, root);
  const head = git(root, ["rev-parse", "--verify", "HEAD"]).trim();
  const policies = parsePolicies(root, head);
  const entries = planExport(root, head, policies);
  readBlobs(root, entries);
  applyPackageVersion(entries, policies.version);
  const outputEntries = [...entries, makeManifest(entries)];
  if (inspect(outputEntries, policies)) {
    process.exitCode = 1;
    return;
  }
  if (values["dry-run"]) {
    console.log("Dry run complete. No files written to the output directory.");
    return;
  }
  writeExport(output, outputEntries, values, policies.version);
  console.log(`Exported ${entries.length} files plus ${manifestPath}.`);
}

try {
  main();
} catch (error) {
  if (["ENOENT", "ENOTDIR", "ENOTEMPTY", "EEXIST", "EACCES", "EPERM"].includes(error.code)) {
    console.error(`OSS export failed during filesystem access (${error.code}).`);
  } else {
    console.error(error.message);
  }
  process.exitCode = 1;
}
