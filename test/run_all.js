const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

function runAll() {
  const testDir = __dirname;
  const testFiles = fs
    .readdirSync(testDir)
    .filter((name) => /^test_.*\.js$/.test(name))
    .sort();

  if (testFiles.length === 0) {
    console.log('No test_*.js files found in test/.');
    process.exit(0);
  }

  let failed = 0;

  for (const file of testFiles) {
    const filePath = path.join(testDir, file);
    console.log(`\n=== Running ${file} ===`);
    const result = spawnSync(process.execPath, [filePath], {
      stdio: 'inherit',
    });

    if (result.error) {
      console.error(`Error executing ${file}:`, result.error.message);
      failed += 1;
    } else if (result.status !== 0) {
      console.error(`FAILED: ${file} (exit code ${result.status})`);
      failed += 1;
    } else {
      console.log(`PASSED: ${file}`);
    }
  }

  console.log(`\nTest summary: ${testFiles.length - failed}/${testFiles.length} passed.`);
  if (failed > 0) {
    process.exit(1);
  }
}

runAll();
