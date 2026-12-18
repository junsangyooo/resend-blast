// Release builds, all from this machine, nothing uploaded. Usage: node scripts/release.mjs <mac|win|linux>...
//   mac    release/macos/email-blast-<v>-mac-{arm64,x64}.dmg   ad-hoc signed, not notarized
//   win    release/windows/email-blast-<v>-win-setup.exe       one NSIS installer with x64 + arm64, unsigned
//   linux  release/linux/email-blast-server-<v>.tar.gz         deploy/linux + the prebuilt app for its Docker image
// Every target first builds the UI (packages/ui/dist) and build/resources (scripts/build-resources.mjs).
import { copyFileSync, cpSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { BuildError, exposePnpm, main, pnpm, root, run, version } from './lib.mjs';
import { writeTarGz } from './tar.mjs';

const DESKTOP = {
  mac: { folder: 'macos', platform: 'MAC', ext: '.dmg' },
  win: { folder: 'windows', platform: 'WINDOWS', ext: '.exe' },
};
const desktopDir = path.join(root, 'apps', 'desktop');

function report(dir, ext) {
  const files = readdirSync(dir).filter((f) => f.endsWith(ext));
  if (files.length === 0) throw new BuildError(`no ${ext} file in ${path.relative(root, dir)}`);
  for (const f of files) console.log(`  ${path.relative(root, path.join(dir, f))}  ${(statSync(path.join(dir, f)).size / 2 ** 20).toFixed(1)} MiB`);
}

async function packDesktop(os) {
  const { folder, platform, ext } = DESKTOP[os];
  const out = path.join(root, 'release', folder);
  rmSync(out, { recursive: true, force: true });
  const fromDesktop = createRequire(path.join(desktopDir, 'package.json'));
  const builder = fromDesktop('electron-builder');
  process.env.CSC_IDENTITY_AUTO_DISCOVERY = 'false'; // never pick a signing certificate from the keychain
  exposePnpm(); // electron-builder runs `pnpm list` (it finds no runtime dependencies: everything is bundled)
  await builder.build({
    projectDir: desktopDir,
    targets: builder.Platform[platform].createTarget(), // targets and architectures from electron-builder.yml
    publish: 'never',
    config: {
      extraMetadata: { version },
      electronVersion: fromDesktop('electron/package.json').version,
      directories: { output: out },
    },
  });
  // Keep only the installers: the unpacked apps electron-builder leaves beside them (mac/, mac-arm64/, win-unpacked/)
  // would show up in Spotlight and the Start menu search as extra copies of the app.
  for (const f of readdirSync(out)) if (!f.endsWith(ext)) rmSync(path.join(out, f), { recursive: true, force: true });
  console.log(`\n${os}:`);
  report(out, ext);
}

function packLinux() {
  const name = `email-blast-server-${version}`;
  const out = path.join(root, 'release', 'linux');
  const stage = path.join(out, name);
  rmSync(out, { recursive: true, force: true });
  cpSync(path.join(root, 'deploy', 'linux'), stage, { recursive: true, filter: (src) => !src.endsWith('.DS_Store') });
  copyFileSync(path.join(root, 'apps', 'server', 'Dockerfile'), path.join(stage, 'Dockerfile'));
  mkdirSync(path.join(stage, 'app', 'dist'), { recursive: true });
  copyFileSync(path.join(root, 'apps', 'server', 'dist', 'server.mjs'), path.join(stage, 'app', 'dist', 'server.mjs'));
  cpSync(path.join(root, 'packages', 'ui', 'dist'), path.join(stage, 'app', 'ui'), { recursive: true });
  cpSync(path.join(root, 'build', 'resources'), path.join(stage, 'app', 'resources'), { recursive: true });
  writeFileSync(path.join(stage, 'VERSION'), `${version}\n`);
  writeTarGz(stage, path.join(out, `${name}.tar.gz`));
  rmSync(stage, { recursive: true, force: true });
  console.log('\nlinux:');
  report(out, '.tar.gz');
}

main(async () => {
  const targets = process.argv.slice(2);
  const unknown = targets.filter((t) => !['mac', 'win', 'linux'].includes(t));
  if (targets.length === 0 || unknown.length > 0) throw new BuildError('usage: node scripts/release.mjs <mac|win|linux>...');
  console.log(`Email Blast ${version}: ${targets.join(', ')}`);

  pnpm(['--filter', '@email-blast/ui', 'build']);
  run(process.execPath, [path.join(root, 'scripts', 'build-resources.mjs')]);

  const desktop = targets.filter((t) => t in DESKTOP);
  if (desktop.length > 0) {
    run(process.execPath, ['scripts/build-main.mjs'], { cwd: desktopDir });
    run(process.execPath, ['scripts/build-icon.mjs'], { cwd: desktopDir });
    for (const os of desktop) await packDesktop(os);
  }
  if (targets.includes('linux')) {
    pnpm(['--filter', '@email-blast/server', 'build']);
    packLinux();
  }
});
