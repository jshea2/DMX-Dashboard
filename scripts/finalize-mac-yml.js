const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');
const distPath = path.join(root, 'dist');
const armSrc = path.join(distPath, 'latest-mac.yml');
const armDest = path.join(distPath, 'latest-mac-arm64.yml');
const x64Src = path.join(distPath, 'latest-mac-x64.yml');
const x64Dest = path.join(distPath, 'latest-mac.yml');

// `--merge-only <dir>` just repairs the files in <dir> (used to fix an
// already-collected release) without the post-build renames.
const mergeOnlyIndex = process.argv.indexOf('--merge-only');
const mergeOnlyDir = mergeOnlyIndex !== -1 ? path.resolve(process.argv[mergeOnlyIndex + 1] || distPath) : null;

if (!mergeOnlyDir) {
  if (!fs.existsSync(armSrc)) {
    console.error('[finalize-mac-yml] latest-mac.yml not found after arm64 build.');
    process.exit(1);
  }

  fs.renameSync(armSrc, armDest);

  if (fs.existsSync(x64Src)) {
    fs.renameSync(x64Src, x64Dest);
  } else {
    console.warn('[finalize-mac-yml] latest-mac-x64.yml not found; leaving latest-mac.yml as arm64.');
  }
}

// The updater on every Mac reads latest-mac.yml and picks the entry whose file
// name contains "arm64" on Apple Silicon. So latest-mac.yml must list both
// builds; with only the Intel files, Apple Silicon Macs update onto the Intel app.
const readFileEntries = (content) => {
  const blocks = [];
  let current = null;
  let inFiles = false;
  for (const line of content.split(/\r?\n/)) {
    if (/^files:\s*$/.test(line)) {
      inFiles = true;
      continue;
    }
    if (!inFiles) continue;
    if (/^\s+-\s+url:\s+/.test(line)) {
      current = [line];
      blocks.push(current);
    } else if (/^\s+\S/.test(line) && current) {
      current.push(line);
    } else {
      break;
    }
  }
  return blocks;
};

const mergeArm64Entries = (x64Path, armPath) => {
  if (!fs.existsSync(x64Path) || !fs.existsSync(armPath)) return false;
  const x64Content = fs.readFileSync(x64Path, 'utf8');
  const armBlocks = readFileEntries(fs.readFileSync(armPath, 'utf8'))
    .filter((block) => !x64Content.includes(block[0].trim()));
  if (armBlocks.length === 0) return false;

  const lines = x64Content.split(/\r?\n/);
  const filesIndex = lines.findIndex((line) => /^files:\s*$/.test(line));
  if (filesIndex === -1) return false;
  let insertAt = filesIndex + 1;
  while (insertAt < lines.length && /^\s+\S/.test(lines[insertAt])) {
    insertAt += 1;
  }
  lines.splice(insertAt, 0, ...armBlocks.flat());
  fs.writeFileSync(x64Path, lines.join('\n'));
  return true;
};

if (mergeOnlyDir) {
  const merged = mergeArm64Entries(
    path.join(mergeOnlyDir, 'latest-mac.yml'),
    path.join(mergeOnlyDir, 'latest-mac-arm64.yml')
  );
  console.log(`[finalize-mac-yml] ${merged ? 'Added arm64 entries to' : 'No change needed in'} ${path.join(mergeOnlyDir, 'latest-mac.yml')}`);
} else {
  mergeArm64Entries(x64Dest, armDest);
  console.log('[finalize-mac-yml] Wrote latest-mac-arm64.yml and latest-mac.yml (both architectures)');
}
