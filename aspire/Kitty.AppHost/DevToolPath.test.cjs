'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const helper = path.join(__dirname, 'DevToolPath.cs');
const PF = 'C:\\Program Files';
const GO = 'C:\\Program Files\\Go\\bin';
const GO_EXE = GO + '\\go.exe';
const HOME = 'C:\\Users\\Jane Doe';
const UV = HOME + '\\.local\\bin';
const UV_EXE = UV + '\\uv.exe';

const cases = {
  stale: { path: 'C:\\Windows;C:\\Windows\\System32', files: [GO_EXE, UV_EXE] },
  staleTrailingSemicolon: { path: 'C:\\Windows;', files: [GO_EXE, UV_EXE] },
  emptyPath: { path: '', files: [GO_EXE] },
  goPresent: { path: 'C:\\Windows;' + GO, files: [GO_EXE, UV_EXE] },
  goTrailingSlashQuoted: { path: '"' + GO + '\\";C:\\Windows', files: [GO_EXE] },
  bothPresent: { path: GO + ';' + UV + ';' + GO, files: [GO_EXE, UV_EXE] },
  missingExes: { path: 'C:\\Windows', files: [] },
  dirOnPathWithoutExe: { path: 'C:\\Windows;' + GO, files: [] },
  precedence: { path: 'D:\\tools\\go;C:\\Windows', files: ['D:\\tools\\go\\go.exe', GO_EXE, UV_EXE] },
  caseInsensitive: { path: 'c:\\program files\\go\\bin', files: ['c:\\program files\\go\\bin\\go.exe'] },
  relativeIgnored: { path: '.;bin;', files: ['bin\\go.exe', '.\\go.exe', 'bin\\uv.exe', GO_EXE] },
  relativeRootIgnored: { path: 'C:\\Windows', programFiles: 'ProgramFiles', userProfile: '.', files: ['ProgramFiles\\Go\\bin\\go.exe', '.\\.local\\bin\\uv.exe'] },
  onlyUv: { path: 'C:\\Windows', files: [UV_EXE] },
};

for (const c of Object.values(cases)) {
  c.programFiles ??= PF;
  c.userProfile ??= HOME;
}

let workDir;
let results;

test.before(() => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kitty-devpath-'));
  const escaped = helper.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  fs.writeFileSync(path.join(workDir, 'Harness.csproj'), `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <OutputType>Exe</OutputType>
    <TargetFramework>net10.0</TargetFramework>
    <ImplicitUsings>enable</ImplicitUsings>
    <Nullable>enable</Nullable>
  </PropertyGroup>
  <ItemGroup>
    <Compile Include="${escaped}" Link="DevToolPath.cs" />
  </ItemGroup>
</Project>
`);
  fs.writeFileSync(path.join(workDir, 'Program.cs'), `using System.Text.Json;

var cases = JsonSerializer.Deserialize<Dictionary<string, Case>>(File.ReadAllText(args[0]))!;
var output = new Dictionary<string, string?>();
foreach (var (name, c) in cases)
{
    var files = new HashSet<string>(c.files, StringComparer.OrdinalIgnoreCase);
    output[name] = DevToolPath.Resolve(c.path, c.programFiles, c.userProfile, files.Contains);
}
Console.Out.Write(JsonSerializer.Serialize(output));

record Case(string? path, string? programFiles, string? userProfile, string[] files);
`);
  fs.writeFileSync(path.join(workDir, 'cases.json'), JSON.stringify(cases));

  const env = { ...process.env, DOTNET_NOLOGO: '1', DOTNET_CLI_TELEMETRY_OPTOUT: '1' };
  const run = spawnSync('dotnet', ['run', '--project', workDir, '--', path.join(workDir, 'cases.json')], { env, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  results = JSON.parse(run.stdout);
});

test.after(() => {
  if (workDir) {
    fs.rmSync(workDir, { recursive: true, force: true });
  }
});

test('stale PATH gets go and uv appended after existing entries', () => {
  assert.equal(results.stale, `C:\\Windows;C:\\Windows\\System32;${GO};${UV}`);
  assert.equal(results.staleTrailingSemicolon, `C:\\Windows;${GO};${UV}`);
  assert.equal(results.emptyPath, GO);
});

test('tools already resolvable are not added again', () => {
  assert.equal(results.goPresent, `C:\\Windows;${GO};${UV}`);
  assert.equal(results.goTrailingSlashQuoted, cases.goTrailingSlashQuoted.path);
  assert.equal(results.caseInsensitive, cases.caseInsensitive.path);
});

test('duplicates are not introduced and result is idempotent', () => {
  assert.equal(results.bothPresent, cases.bothPresent.path);
  const second = results.stale;
  assert.equal(second.split(GO).length - 1, 1);
  assert.equal(second.split(UV).length - 1, 1);
});

test('missing executables leave PATH untouched', () => {
  assert.equal(results.missingExes, 'C:\\Windows');
  assert.equal(results.dirOnPathWithoutExe, cases.dirOnPathWithoutExe.path);
});

test('existing precedence is preserved', () => {
  assert.equal(results.precedence, `D:\\tools\\go;C:\\Windows;${UV}`);
  assert.equal(results.onlyUv, `C:\\Windows;${UV}`);
});

test('paths with spaces are handled', () => {
  assert.ok(results.stale.includes('C:\\Program Files\\Go\\bin'));
  assert.ok(results.stale.includes('C:\\Users\\Jane Doe\\.local\\bin'));
});

test('relative entries and roots are never searched or used', () => {
  assert.equal(results.relativeIgnored, `.;bin;${GO}`.replace(/;$/, ''));
  assert.equal(results.relativeRootIgnored, 'C:\\Windows');
});
