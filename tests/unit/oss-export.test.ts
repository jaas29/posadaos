import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, assert, beforeEach, describe, expect, it } from "vitest";

const project = resolve(import.meta.dirname, "../..");
const exporter = join(project, "scripts/oss-export.mjs");
const policyFile = join(project, "oss/scan-patterns.txt");
const fixtureRules = [
  "internal lodge",
  String.raw`\+000[ -]?\d{4}[ -]?\d{4}`,
  String.raw`[A-Z0-9]+@(?!(?:example\.com|example\.org)\b)[A-Z0-9-]+\.(?!(?:test|example)\b)[A-Z]{2,}\b`,
  String.raw`vendor[ _-]*property[ _-]*id\s*[:=]\s*\d+`,
] as const;
const samples = [
  "INTERNAL LODGE",
  "+000 0123-4567",
  ["operator", "demo.invalid"].join("@"),
  "Vendor property ID: 1234",
] as const;
let scratch: string;
let repo: string;
let output: string;

function git(cwd: string, ...args: string[]) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr);
  return result.stdout.trim();
}

function write(path: string, data: string | Buffer) {
  const target = join(repo, path);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, data);
}

function commit(message = "Synthetic source change") {
  git(repo, "add", "--all");
  git(repo, "commit", "--quiet", "-m", message);
}

function run(...args: string[]) {
  return spawnSync(process.execPath, [exporter, "--out", output, ...args], {
    cwd: repo,
    encoding: "utf8",
  });
}

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "posada-export-test-"));
  repo = join(scratch, "source");
  output = join(scratch, "output");
  mkdirSync(repo);
  git(repo, "init", "--quiet", "--template=");
  git(repo, "config", "user.name", "Synthetic Source");
  git(repo, "config", "user.email", "source@example.test");
  git(repo, "config", "commit.gpgsign", "false");
  git(repo, "config", "core.hooksPath", join(scratch, "no-hooks"));
  write("oss/allowlist.txt", "/src/**\n!/src/internal/\n!/src/internal/**\n/.gitignore\n");
  write("oss/scan-patterns.txt", fixtureRules.join("\n"));
  write(".gitignore", "ignored.txt\n");
  write("src/module.ts", "export const current = true;\n");
  commit("Synthetic source root");
});

afterEach(() => {
  rmSync(scratch, { recursive: true, force: true });
});

describe("oss export", () => {
  it("exports HEAD from Git and records allowlist and override provenance", () => {
    write("src/internal/note.txt", samples[0]);
    write("src/.sample", "tracked dotfile");
    write("src/replaced.txt", samples[0]);
    write("docs/internal.md", samples[0]);
    write("oss/overrides/src/replaced.txt", "override version");
    write("oss/overrides/README.md", "public readme");
    commit();
    write("src/module.ts", "dirty working copy");
    write("ignored.txt", "ignored");
    write("src/untracked.txt", "untracked");
    write("src/staged.txt", "staged");
    git(repo, "add", "src/staged.txt");

    mkdirSync(output);
    const result = run();
    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Included outputs: 5; excluded HEAD paths: 4");
    expect(readdirSync(output).sort()).toEqual([
      ".gitignore",
      "OSS-MANIFEST.txt",
      "README.md",
      "src",
    ]);
    expect(readdirSync(join(output, "src")).sort()).toEqual([
      ".sample",
      "module.ts",
      "replaced.txt",
    ]);
    expect(readFileSync(join(output, "src/module.ts"), "utf8")).toContain("current = true");
    expect(readFileSync(join(output, "src/replaced.txt"), "utf8")).toBe("override version");
    expect(readFileSync(join(output, "OSS-MANIFEST.txt"), "utf8")).toBe(
      "# Source\tPath\nallowlist\t.gitignore\noverride\tREADME.md\nallowlist\tsrc/.sample\nallowlist\tsrc/module.ts\noverride\tsrc/replaced.txt\n",
    );
    expect(run().stderr).toContain("Output directory is not empty");
  });

  it("scans all selected text and refuses to write a release with unapproved findings", () => {
    write("src/flagged.txt", samples.join("\n"));
    write(
      "src/allowed.txt",
      "guest@hotel.test\nguest@hotel.example\nuser@example.com\nuser@example.org",
    );
    write("src/demo.png", Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 0xff]));
    write("src/demo.svg", `<svg><!-- ${samples[0]} --></svg>`);
    commit();

    for (const args of [[], ["--dry-run", "--init-git"]]) {
      const result = run(...args);
      expect(result.status).toBe(1);
      expect(result.stderr).toBe("");
      for (const [index, sample] of samples.entries()) {
        expect(result.stdout).toContain(
          `"src/flagged.txt":${index + 1}:scan-patterns.txt:${index + 1}`,
        );
        expect(result.stdout).not.toContain(sample);
      }
      expect(result.stdout).not.toContain("src/allowed.txt");
      expect(result.stdout).toContain("Unapproved findings: 5");
      expect(result.stdout).toContain("Images and binaries for manual review: 2");
      expect(result.stdout).toContain('"src/demo.png"');
      expect(result.stdout).toContain('"src/demo.svg":1:scan-patterns.txt:1');
      expect(existsSync(output)).toBe(false);
    }
  });

  it("applies exact path/regex exceptions only to the matching file contents", () => {
    const rule = fixtureRules[3];
    write("src/demo.txt", samples[3]);
    write("src/other.txt", samples[3]);
    write("oss/scan-allow.txt", `src/demo.txt:${rule}:fictional vendor: test only\n`);
    commit();

    const failed = run("--dry-run");
    expect(failed.status).toBe(1);
    expect(failed.stdout).not.toContain("src/demo.txt");
    expect(failed.stdout).toContain('"src/other.txt":1:scan-patterns.txt:4');

    write("src/other.txt", "safe content");
    commit();
    const clean = run("--dry-run");
    expect(clean.status).toBe(0);
    expect(clean.stdout).toContain("Unapproved findings: 0");
    expect(existsSync(output)).toBe(false);
  });

  it("redacts matching filenames", () => {
    write(`src/${samples[0]}.txt`, "safe contents");
    commit();
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stdout).toContain("[redacted path]:path:scan-patterns.txt:1");
    expect(result.stdout).not.toContain(samples[0]);
    expect(existsSync(output)).toBe(false);
  });

  it("refuses output inside the repo, including through a symlink", () => {
    const link = join(scratch, "source-link");
    symlinkSync(repo, link, "dir");
    for (const path of [join(repo, "nested/export"), join(link, "nested/export")]) {
      output = path;
      const result = run("--dry-run");
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Output must be outside the source repository");
      expect(existsSync(output)).toBe(false);
    }
  });

  it.each(["src/.env.local", "src/file.XLSX", "src/.backups/old.sql", "oss/overrides/.env"])(
    "rejects a forbidden path %s even when selected",
    (path) => {
      write(path, "synthetic");
      commit();
      const result = run();
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("Forbidden export path");
      expect(existsSync(output)).toBe(false);
    },
  );

  it("refuses to copy a tracked symbolic link", () => {
    symlinkSync("module.ts", join(repo, "src/linked.ts"));
    commit();
    const result = run();
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Expected a regular tracked file");
    expect(existsSync(output)).toBe(false);
  });

  it("initializes one release commit with the provided identity and no source history", () => {
    write(".gitignore", "/src/\n");
    write("oss/overrides/src/new.ts", "export const added = true;\n");
    commit();
    const sourceHead = git(repo, "rev-parse", "HEAD");
    git(repo, "remote", "add", "origin", "https://git.example.test/source.git");
    const result = run(
      "--init-git",
      "--author-name",
      "Demo Maintainer",
      "--author-email",
      "maintainer@example.test",
    );

    expect(result.stderr).toBe("");
    expect(result.status).toBe(0);
    expect(git(output, "rev-list", "--count", "--all")).toBe("1");
    expect(git(output, "log", "-1", "--format=%an <%ae>%n%s")).toBe(
      "Demo Maintainer <maintainer@example.test>\nPosadaOS v1.0.0 — initial open-source release",
    );
    expect(git(output, "log", "-1", "--format=%P")).toBe("");
    expect(git(output, "ls-files")).toContain("src/new.ts");
    expect(git(output, "remote")).toBe("");
    expect(spawnSync("git", ["cat-file", "-t", sourceHead], { cwd: output }).status).not.toBe(0);
  });

  it.skipIf(!existsSync(policyFile))("detects a sample for every internal policy regex", () => {
    const patterns = readFileSync(policyFile, "utf8")
      .split(/\r?\n/u)
      .filter((line) => line.trim() && !line.startsWith("#"));
    const fromLiteral = (pattern: string) => pattern.replaceAll("\\.", ".");
    const sampleBuilders = Array.from({ length: 16 }, () => fromLiteral);
    sampleBuilders[5] = (pattern) => `«${pattern.match(/\p{L}{4}/u)?.[0]?.toUpperCase()}»`;
    sampleBuilders[9] = (pattern) => pattern.replace(".*", " demo ");
    sampleBuilders[10] = () => "+" + ["506", "8123", "4567"].join(" ");
    sampleBuilders[11] = () => ["guest", "mail.co"].join("@");
    sampleBuilders[12] = () => ["cloudbeds_property_id", "=", "987654"].join(" ");
    sampleBuilders[14] = () => ["reservations", "(9)", ".xlsx"].join(" ").replace(") .", ").");
    expect(patterns).toHaveLength(sampleBuilders.length);
    for (const [index, buildSample] of sampleBuilders.entries()) {
      const pattern = patterns[index];
      assert(pattern, `Missing rule ${index + 1}`);
      expect(new RegExp(pattern, "iu").test(buildSample(pattern)), `rule ${index + 1}`).toBe(true);
    }
    const emailPattern = patterns[11];
    assert(emailPattern, "Missing email rule");
    const email = new RegExp(emailPattern, "iu");
    expect(email.test("noreply@posadaos.invalid")).toBe(false);
    expect(email.test(["other", "posadaos.invalid"].join("@"))).toBe(false);
    expect(email.test(["other", "gmail.com"].join("@"))).toBe(true);
    const phone = new RegExp(patterns[10] ?? "", "iu");
    expect(phone.test("+506 0000 0001")).toBe(false);
    for (const domain of [
      "hotel.test",
      "hotel.example",
      "example.com",
      "example.org",
      "users.noreply.github.com",
    ]) {
      expect(email.test(`guest@${domain}`)).toBe(false);
    }
  });
});
