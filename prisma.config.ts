import 'dotenv/config';
import { defineConfig as ormConfig, postgres18, postgresDriver } from '@prisma/orm-postgres/config';
import { definePrismaConfig } from 'prisma/config';

export default definePrismaConfig({
  orm: ormConfig({
    contract: {
      path: "./prisma/contract.prisma",
      requiredCapabilities: [...postgres18, ...postgresDriver],
    },
    output: "./src/generated/prisma",
    db: {
      connection: process.env['DATABASE_URL']!,
    },
  }),
});
