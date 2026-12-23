import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, resolve } from 'node:path';
import { after, describe, it } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
const envModuleUrl = pathToFileURL(
  resolve(currentDir, '../../src/config/env.ts'),
).href;
const require = createRequire(import.meta.url);
const tsxLoaderUrl = pathToFileURL(require.resolve('tsx')).href;

const emptyDir = mkdtempSync(resolve(tmpdir(), 'safar-env-test-'));

after(() => {
  rmSync(emptyDir, { recursive: true, force: true });
});

const OLD_DEFAULT_JWT_SECRET = 'dev-only-jwt-secret-change-in-production';
const OLD_DEFAULT_QR_SECRET = 'dev-only-qr-signing-secret-change-in-prod';
const VALID_JWT_SECRET = 'test-valid-jwt-secret-value-0123456789'.slice(0, 32);
const VALID_QR_SECRET = 'test-valid-qr-signing-value-0123456789'.slice(0, 32);
const VALID_USSD_SECRET = 'test-valid-ussd-gateway-val-0123456789'.slice(0, 32);
const SHORT_JWT_SECRET = 'test-short-jwt-secret-value-0123456789'.slice(0, 31);
const SHORT_QR_SECRET = 'test-short-qr-signing-value-0123456789'.slice(0, 31);
const SHORT_USSD_SECRET = 'test-short-ussd-gateway-val-0123456789'.slice(0, 31);
const NODE_ENVS = ['development', 'test', 'production'] as const;

const loadEnvScript = `
try {
  const { env } = await import(${JSON.stringify(envModuleUrl)});
  process.stdout.write(JSON.stringify({
    nodeEnv: env.NODE_ENV,
    jwtSecretLength: env.JWT_SECRET.length,
    qrSigningSecretLength: env.QR_SIGNING_SECRET.length,
    ussdGatewaySecretLength: env.USSD_GATEWAY_SECRET?.length ?? null,
  }));
} catch (error) {
  process.stderr.write(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
`;

function buildCleanEnv(
  overrides: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(process.env)) {
    if (value === undefined) continue;
    const upper = key.toUpperCase();
    if (
      upper === 'JWT_SECRET' ||
      upper === 'QR_SIGNING_SECRET' ||
      upper === 'USSD_GATEWAY_SECRET' ||
      upper === 'DATABASE_URL' ||
      upper === 'NODE_ENV' ||
      upper === 'NODE_OPTIONS' ||
      upper.startsWith('DOTENV_')
    ) {
      continue;
    }
    clean[key] = value;
  }

  clean.DATABASE_URL = 'postgresql://test:test@localhost:5432/test';

  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) {
      delete clean[key];
    } else {
      clean[key] = value;
    }
  }

  return clean;
}

function runEnvCheck(overrides: Record<string, string | undefined>) {
  return spawnSync(
    process.execPath,
    ['--import', tsxLoaderUrl, '--input-type=module', '-e', loadEnvScript],
    {
      cwd: emptyDir,
      env: buildCleanEnv(overrides),
      encoding: 'utf8',
    },
  );
}

function assertSecretFailure(
  overrides: Record<string, string | undefined>,
  expectedVar: 'JWT_SECRET' | 'QR_SIGNING_SECRET' | 'USSD_GATEWAY_SECRET',
  disallowedValues: readonly string[],
) {
  const result = runEnvCheck(overrides);
  assert.ifError(result.error);
  assert.notEqual(result.status, 0, 'Expected process to fail');
  assert.ok(
    result.stderr.includes(expectedVar),
    `Expected error message to name ${expectedVar}, got: ${result.stderr}`,
  );
  for (const secret of disallowedValues) {
    assert.ok(
      !result.stderr.includes(secret),
      `Error message must not contain secret value for ${expectedVar}`,
    );
  }
}

describe('environment secret validation', () => {
  for (const nodeEnv of NODE_ENVS) {
    it(`loads valid secrets when NODE_ENV=${nodeEnv}`, () => {
      const result = runEnvCheck({
        NODE_ENV: nodeEnv,
        JWT_SECRET: VALID_JWT_SECRET,
        QR_SIGNING_SECRET: VALID_QR_SECRET,
      });

      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);

      const parsed = JSON.parse(result.stdout) as {
        nodeEnv: string;
        jwtSecretLength: number;
        qrSigningSecretLength: number;
        ussdGatewaySecretLength: number | null;
      };
      assert.equal(parsed.nodeEnv, nodeEnv);
      assert.equal(parsed.jwtSecretLength, 32);
      assert.equal(parsed.qrSigningSecretLength, 32);
      assert.equal(parsed.ussdGatewaySecretLength, null);
    });

    it(`allows USSD_GATEWAY_SECRET when unset (NODE_ENV=${nodeEnv})`, () => {
      const result = runEnvCheck({
        NODE_ENV: nodeEnv,
        JWT_SECRET: VALID_JWT_SECRET,
        QR_SIGNING_SECRET: VALID_QR_SECRET,
        USSD_GATEWAY_SECRET: undefined,
      });

      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);

      const parsed = JSON.parse(result.stdout) as {
        ussdGatewaySecretLength: number | null;
      };
      assert.equal(parsed.ussdGatewaySecretLength, null);
    });

    it(`treats empty USSD_GATEWAY_SECRET as not configured (NODE_ENV=${nodeEnv})`, () => {
      const result = runEnvCheck({
        NODE_ENV: nodeEnv,
        JWT_SECRET: VALID_JWT_SECRET,
        QR_SIGNING_SECRET: VALID_QR_SECRET,
        USSD_GATEWAY_SECRET: '',
      });

      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);

      const parsed = JSON.parse(result.stdout) as {
        ussdGatewaySecretLength: number | null;
      };
      assert.equal(parsed.ussdGatewaySecretLength, null);
    });

    it(`fails when USSD_GATEWAY_SECRET is too short (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: VALID_JWT_SECRET,
          QR_SIGNING_SECRET: VALID_QR_SECRET,
          USSD_GATEWAY_SECRET: SHORT_USSD_SECRET,
        },
        'USSD_GATEWAY_SECRET',
        [SHORT_USSD_SECRET, VALID_JWT_SECRET, VALID_QR_SECRET],
      );
    });

    it(`loads valid USSD_GATEWAY_SECRET when NODE_ENV=${nodeEnv}`, () => {
      const result = runEnvCheck({
        NODE_ENV: nodeEnv,
        JWT_SECRET: VALID_JWT_SECRET,
        QR_SIGNING_SECRET: VALID_QR_SECRET,
        USSD_GATEWAY_SECRET: VALID_USSD_SECRET,
      });

      assert.ifError(result.error);
      assert.equal(result.status, 0, result.stderr);

      const parsed = JSON.parse(result.stdout) as {
        ussdGatewaySecretLength: number | null;
      };
      assert.equal(parsed.ussdGatewaySecretLength, 32);
    });

    it(`fails when JWT_SECRET is missing (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: undefined,
          QR_SIGNING_SECRET: VALID_QR_SECRET,
        },
        'JWT_SECRET',
        [VALID_QR_SECRET],
      );
    });

    it(`fails when QR_SIGNING_SECRET is missing (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: VALID_JWT_SECRET,
          QR_SIGNING_SECRET: undefined,
        },
        'QR_SIGNING_SECRET',
        [VALID_JWT_SECRET],
      );
    });

    it(`fails when JWT_SECRET is too short (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: SHORT_JWT_SECRET,
          QR_SIGNING_SECRET: VALID_QR_SECRET,
        },
        'JWT_SECRET',
        [SHORT_JWT_SECRET, VALID_QR_SECRET],
      );
    });

    it(`fails when QR_SIGNING_SECRET is too short (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: VALID_JWT_SECRET,
          QR_SIGNING_SECRET: SHORT_QR_SECRET,
        },
        'QR_SIGNING_SECRET',
        [SHORT_QR_SECRET, VALID_JWT_SECRET],
      );
    });

    it(`fails when JWT_SECRET equals old JWT default (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: OLD_DEFAULT_JWT_SECRET,
          QR_SIGNING_SECRET: VALID_QR_SECRET,
        },
        'JWT_SECRET',
        [OLD_DEFAULT_JWT_SECRET, VALID_QR_SECRET],
      );
    });

    it(`fails when JWT_SECRET equals old QR default (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: OLD_DEFAULT_QR_SECRET,
          QR_SIGNING_SECRET: VALID_QR_SECRET,
        },
        'JWT_SECRET',
        [OLD_DEFAULT_QR_SECRET, VALID_QR_SECRET],
      );
    });

    it(`fails when QR_SIGNING_SECRET equals old QR default (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: VALID_JWT_SECRET,
          QR_SIGNING_SECRET: OLD_DEFAULT_QR_SECRET,
        },
        'QR_SIGNING_SECRET',
        [OLD_DEFAULT_QR_SECRET, VALID_JWT_SECRET],
      );
    });

    it(`fails when QR_SIGNING_SECRET equals old JWT default (NODE_ENV=${nodeEnv})`, () => {
      assertSecretFailure(
        {
          NODE_ENV: nodeEnv,
          JWT_SECRET: VALID_JWT_SECRET,
          QR_SIGNING_SECRET: OLD_DEFAULT_JWT_SECRET,
        },
        'QR_SIGNING_SECRET',
        [OLD_DEFAULT_JWT_SECRET, VALID_JWT_SECRET],
      );
    });
  }
});
