'use strict';

const { prepareSource, checkInputs, inspectToolchain, cargoArguments, cargoEnvironment, run, buildHelper } = require('./build-helper.cjs');

try {
  prepareSource();
  checkInputs();
  const toolchain = inspectToolchain();
  run(toolchain.cargo, [...cargoArguments('test'), '--all-targets'], 'Rust helper tests', { env: cargoEnvironment() });
  // Cargo test builds a test harness, not the normal JSONL executable used by
  // the Node bridge. Build that binary before the JavaScript integration tests.
  buildHelper({ toolchain });
} catch (error) {
  console.error(`Rust verification failed: ${error.message}`);
  process.exitCode = 1;
}
