import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";

const projectRoot = path.join(__dirname, "..", "..");
const workflow = readFileSync(path.join(projectRoot, ".github", "workflows", "windows-release.yml"), "utf8").replace(
  /\r\n/g,
  "\n"
);
const packageJson = require(path.join(projectRoot, "package.json")) as { scripts: Record<string, string> };
const builderConfig = require(path.join(projectRoot, "electron-builder.config.cjs")) as {
  productName: string;
  directories: { output: string };
  win: { artifactName: string; target: Array<{ target: string; arch: string[] }> };
};

const steps = workflow
  .split(/^ {6}- name: /m)
  .slice(1)
  .map((block) => ({ name: block.slice(0, block.indexOf("\n")), block }));

function getStep(name: string): string {
  const step = steps.find((candidate) => candidate.name === name);
  assert.ok(step, `Release workflow should have a "${name}" step`);
  return step.block;
}

test("release workflow runs on Windows for version tags and manual runs", () => {
  assert.match(workflow, /^ {2}push:\n {4}tags:\n {6}- "v\*"$/m);
  assert.match(workflow, /^ {2}workflow_dispatch:$/m);
  assert.match(workflow, /^ {6}publish_release:\n(?: {8}.*\n)*? {8}default: false$/m);
  assert.match(workflow, /^ {4}runs-on: windows-latest$/m);
});

test("release workflow checks the code before building, then checksums, uploads and publishes", () => {
  const orderedSteps = [
    "Install dependencies",
    "Typecheck",
    "Test",
    "Set package version from release tag",
    "Build Windows installer",
    "Generate SHA-256 checksums",
    "Upload workflow artifact",
    "Publish GitHub release assets"
  ];

  assert.deepEqual(
    steps.map((step) => step.name).filter((name) => orderedSteps.includes(name)),
    orderedSteps
  );
  assert.match(getStep("Typecheck"), /run: npm run typecheck$/m);
  assert.match(getStep("Test"), /run: npm run test$/m);
  assert.match(getStep("Build Windows installer"), /run: npm run dist:win$/m);
});

test("release workflow pins actions to full commit hashes", () => {
  const actions = [...workflow.matchAll(/^\s*(?:- )?uses: (\S+)/gm)].map((match) => match[1]);

  assert.ok(actions.length > 0);
  for (const action of actions) {
    assert.match(action, /@[0-9a-f]{40}$/, `${action} should be pinned to a commit hash`);
  }
});

test("release workflow publishes only for tags or an explicit manual request", () => {
  const publishCondition =
    "if: ${{ startsWith(github.ref, 'refs/tags/v') || (github.event_name == 'workflow_dispatch' && inputs.publish_release) }}";

  assert.ok(getStep("Set package version from release tag").includes(publishCondition));
  assert.ok(getStep("Publish GitHub release assets").includes(publishCondition));
  assert.match(getStep("Validate manual release inputs"), /inputs\.publish_release && inputs\.release_tag == ''/);
});

test("release workflow accepts only version-shaped release tags", () => {
  for (const name of ["Set package version from release tag", "Publish GitHub release assets"]) {
    const pattern = getStep(name).match(/\$tag -notmatch '([^']+)'/)?.[1];
    assert.ok(pattern, `"${name}" should validate the tag`);
    const tagPattern = new RegExp(pattern);

    assert.equal("v1.2.3".match(tagPattern)?.groups?.version, "1.2.3");
    assert.equal("v1.2.3-beta.1".match(tagPattern)?.groups?.version, "1.2.3-beta.1");
    for (const tag of ["1.2.3", "v1.2", "vnext", "v1.2.3; exit"]) {
      assert.doesNotMatch(tag, tagPattern);
    }
  }
});

test("release workflow signs only when a certificate is configured", () => {
  assert.match(
    getStep("Decode Windows signing certificate"),
    /if: \$\{\{ env\.WINDOWS_CERTIFICATE_CONFIGURED == 'true' \}\}/
  );
  const unsignedStep = getStep("Disable signing when no certificate is configured");
  assert.match(unsignedStep, /if: \$\{\{ env\.WINDOWS_CERTIFICATE_CONFIGURED != 'true' \}\}/);
  assert.match(unsignedStep, /CSC_IDENTITY_AUTO_DISCOVERY=false/);
});

test("installer build matches the files the workflow collects", () => {
  assert.match(packageJson.scripts["dist:win"], /--win nsis --x64 --publish never$/);
  assert.deepEqual(builderConfig.win.target, [{ target: "nsis", arch: ["x64"] }]);
  assert.equal(builderConfig.directories.output, "release");

  const installerName = builderConfig.win.artifactName
    .replace("${productName}", builderConfig.productName)
    .replace("${version}", "1.2.3")
    .replace("${arch}", "x64")
    .replace("${ext}", "exe");
  assert.equal(installerName, "WoW Pull Playlist-Setup-1.2.3-x64.exe");

  assert.match(getStep("Generate SHA-256 checksums"), /-like "\*Setup\*\.exe"/);
  assert.match(getStep("Generate SHA-256 checksums"), /release\\SHA256SUMS\.txt/);
  assert.match(getStep("Upload workflow artifact"), /release\/\*Setup\*\.exe\n\s+release\/SHA256SUMS\.txt/);
  assert.match(getStep("Upload workflow artifact"), /if-no-files-found: error/);
  assert.match(getStep("Publish GitHub release assets"), /-like "\*Setup\*\.exe" -or \$_\.Name -eq "SHA256SUMS\.txt"/);
});
