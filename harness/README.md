# Plugin dev harness

Code for `npm run plugin:setup | plugin:doctor | plugin:preview | plugin:restart | plugin:stop | plugin:browser | test:ui`. The contract, commands, `dev/harness.json`, testkit, exit codes and security notes live in one place: [`docs/plugin-dev-harness.md`](../docs/plugin-dev-harness.md).

Fixtures under `fixtures/` are framework test subjects, not products. Unit tests: `npm run test:harness`; end to end (real host and Chrome): `npm run test:harness:e2e`.
